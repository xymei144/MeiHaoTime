// 多格式代理订阅/节点自动识别解析器 & sing-box 配置生成器
// 支持：订阅链接 (URL)、分享链接 (vmess/vless/trojan/ss/hysteria2/tuic/socks5/http)、
//      Base64 订阅文本、Clash/Mihomo YAML、sing-box / V2Ray / Xray JSON

function decodeBase64Utf8(str) {
  let clean = String(str || '').trim().replace(/-/g, '+').replace(/_/g, '/');
  while (clean.length % 4) clean += '=';
  const bin = atob(clean);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
}

function safeDecodeUri(s) {
  try { return decodeURIComponent(s || ''); } catch { return s || ''; }
}

function makeNodeId(type, server, port, name) {
  const raw = `${type}|${server}|${port}|${name}`;
  let h = 2166136261;
  for (let i = 0; i < raw.length; i++) {
    h ^= raw.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `n_${(h >>> 0).toString(36)}`;
}

function normalizeOutboundTag(id) {
  return `node_${id}`;
}

function buildTlsBlock(enabled, serverName, insecure = false, alpn = null, reality = null, fp = '') {
  if (!enabled && !reality) return undefined;
  const tls = { enabled: true };
  if (serverName) tls.server_name = serverName;
  if (insecure) tls.insecure = true;
  if (Array.isArray(alpn) && alpn.length > 0) tls.alpn = alpn;
  if (fp) tls.utls = { enabled: true, fingerprint: fp };
  if (reality && reality.public_key) {
    tls.reality = { enabled: true, public_key: reality.public_key };
    if (reality.short_id) tls.reality.short_id = reality.short_id;
  }
  return tls;
}

function buildTransportBlock(net, host, path, serviceName) {
  const t = String(net || '').toLowerCase();
  if (!t || t === 'tcp' || t === 'raw' || t === 'none') return undefined;
  if (t === 'ws') {
    const out = { type: 'ws', path: path || '/' };
    if (host) out.headers = { Host: host };
    return out;
  }
  if (t === 'grpc') {
    return { type: 'grpc', service_name: serviceName || path || '' };
  }
  if (t === 'http' || t === 'h2') {
    const out = { type: 'http', path: path || '/' };
    if (host) out.host = host.split(',').map(x => x.trim()).filter(Boolean);
    return out;
  }
  if (t === 'httpupgrade') {
    const out = { type: 'httpupgrade', path: path || '/' };
    if (host) out.host = host;
    return out;
  }
  return undefined;
}

function parseVmessUri(uri) {
  const b64 = uri.slice('vmess://'.length).trim();
  const json = JSON.parse(decodeBase64Utf8(b64));
  const server = String(json.add || '').trim();
  const port = Number(json.port) || 0;
  if (!server || !port) return null;
  const name = String(json.ps || `${server}:${port}`).trim();
  const id = makeNodeId('vmess', server, port, name);
  const tlsOn = String(json.tls || '').toLowerCase() === 'tls';
  const sni = json.sni || json.host || server;
  const outbound = {
    type: 'vmess',
    tag: normalizeOutboundTag(id),
    server,
    server_port: port,
    uuid: String(json.id || '').trim(),
    security: json.scy || 'auto',
    alter_id: Number(json.aid) || 0
  };
  const tls = buildTlsBlock(tlsOn, sni, false, json.alpn ? String(json.alpn).split(',') : null, null, json.fp || '');
  if (tls) outbound.tls = tls;
  const tr = buildTransportBlock(json.net, json.host, json.path, json.path);
  if (tr) outbound.transport = tr;
  return { id, name, type: 'vmess', server, port, outbound };
}

function parseVlessOrTrojanUri(uri, protocol) {
  const u = new URL(uri);
  const server = u.hostname.replace(/^\[|\]$/g, '');
  const port = Number(u.port) || (protocol === 'trojan' ? 443 : 443);
  if (!server || !port) return null;
  const q = u.searchParams;
  const name = safeDecodeUri(u.hash ? u.hash.slice(1) : '') || `${server}:${port}`;
  const id = makeNodeId(protocol, server, port, name);
  const sec = (q.get('security') || (protocol === 'trojan' ? 'tls' : '')).toLowerCase();
  const sni = q.get('sni') || q.get('peer') || q.get('host') || server;
  const insecure = q.get('allowInsecure') === '1' || q.get('insecure') === '1';
  const alpn = q.get('alpn') ? q.get('alpn').split(',').filter(Boolean) : null;
  const fp = q.get('fp') || '';
  const reality = sec === 'reality' ? { public_key: q.get('pbk') || '', short_id: q.get('sid') || '' } : null;

  const outbound = {
    type: protocol,
    tag: normalizeOutboundTag(id),
    server,
    server_port: port
  };
  if (protocol === 'vless') {
    outbound.uuid = safeDecodeUri(u.username);
    if (q.get('flow')) outbound.flow = q.get('flow');
  } else {
    outbound.password = safeDecodeUri(u.username);
  }
  const tls = buildTlsBlock(sec === 'tls' || sec === 'reality', sni, insecure, alpn, reality, fp);
  if (tls) outbound.tls = tls;
  const tr = buildTransportBlock(q.get('type'), q.get('host'), q.get('path'), q.get('serviceName'));
  if (tr) outbound.transport = tr;
  return { id, name, type: protocol, server, port, outbound };
}

function parseSsUri(uri) {
  const hashIdx = uri.indexOf('#');
  const name = hashIdx >= 0 ? safeDecodeUri(uri.slice(hashIdx + 1)) : '';
  const core = (hashIdx >= 0 ? uri.slice(0, hashIdx) : uri).slice('ss://'.length);
  let method = '';
  let password = '';
  let server = '';
  let port = 0;

  if (core.includes('@')) {
    const [userInfoRaw, hostPartRaw] = core.split('@');
    const hostPart = hostPartRaw.split('?')[0].split('/')[0];
    const lastColon = hostPart.lastIndexOf(':');
    server = hostPart.slice(0, lastColon).replace(/^\[|\]$/g, '');
    port = Number(hostPart.slice(lastColon + 1));
    const userInfo = userInfoRaw.includes(':') ? userInfoRaw : decodeBase64Utf8(userInfoRaw);
    const sep = userInfo.indexOf(':');
    method = userInfo.slice(0, sep);
    password = userInfo.slice(sep + 1);
  } else {
    const decoded = decodeBase64Utf8(core.split('?')[0]);
    const atIdx = decoded.lastIndexOf('@');
    const userInfo = decoded.slice(0, atIdx);
    const hostPart = decoded.slice(atIdx + 1);
    const lastColon = hostPart.lastIndexOf(':');
    server = hostPart.slice(0, lastColon).replace(/^\[|\]$/g, '');
    port = Number(hostPart.slice(lastColon + 1));
    const sep = userInfo.indexOf(':');
    method = userInfo.slice(0, sep);
    password = userInfo.slice(sep + 1);
  }
  if (!server || !port || !method) return null;
  const finalName = (name || `${server}:${port}`).trim();
  const id = makeNodeId('shadowsocks', server, port, finalName);
  return {
    id,
    name: finalName,
    type: 'ss',
    server,
    port,
    outbound: {
      type: 'shadowsocks',
      tag: normalizeOutboundTag(id),
      server,
      server_port: port,
      method,
      password
    }
  };
}

function parseHysteria2Uri(uri) {
  const normalized = uri.replace(/^hy2:\/\//i, 'hysteria2://');
  const u = new URL(normalized);
  const server = u.hostname.replace(/^\[|\]$/g, '');
  const port = Number(u.port) || 443;
  if (!server || !port) return null;
  const q = u.searchParams;
  const name = safeDecodeUri(u.hash ? u.hash.slice(1) : '') || `${server}:${port}`;
  const id = makeNodeId('hysteria2', server, port, name);
  const sni = q.get('sni') || server;
  const insecure = q.get('insecure') === '1' || q.get('allowInsecure') === '1';
  const outbound = {
    type: 'hysteria2',
    tag: normalizeOutboundTag(id),
    server,
    server_port: port,
    password: safeDecodeUri(u.username),
    tls: buildTlsBlock(true, sni, insecure, null, null, '')
  };
  if (q.get('obfs') && q.get('obfs-password')) {
    outbound.obfs = { type: q.get('obfs'), password: q.get('obfs-password') };
  }
  return { id, name, type: 'hy2', server, port, outbound };
}

function parseTuicUri(uri) {
  const u = new URL(uri);
  const server = u.hostname.replace(/^\[|\]$/g, '');
  const port = Number(u.port) || 443;
  if (!server || !port) return null;
  const q = u.searchParams;
  const name = safeDecodeUri(u.hash ? u.hash.slice(1) : '') || `${server}:${port}`;
  const id = makeNodeId('tuic', server, port, name);
  const sni = q.get('sni') || server;
  const insecure = q.get('allow_insecure') === '1' || q.get('insecure') === '1';
  const alpn = q.get('alpn') ? q.get('alpn').split(',').filter(Boolean) : ['h3'];
  return {
    id,
    name,
    type: 'tuic',
    server,
    port,
    outbound: {
      type: 'tuic',
      tag: normalizeOutboundTag(id),
      server,
      server_port: port,
      uuid: safeDecodeUri(u.username),
      password: safeDecodeUri(u.password),
      congestion_control: q.get('congestion_control') || 'bbr',
      tls: buildTlsBlock(true, sni, insecure, alpn, null, '')
    }
  };
}

function parseSimpleProxyUri(uri, protocol) {
  const u = new URL(uri);
  const server = u.hostname.replace(/^\[|\]$/g, '');
  const port = Number(u.port) || (protocol === 'socks' ? 1080 : 8080);
  if (!server || !port) return null;
  const name = safeDecodeUri(u.hash ? u.hash.slice(1) : '') || `${server}:${port}`;
  const id = makeNodeId(protocol, server, port, name);
  const outbound = {
    type: protocol,
    tag: normalizeOutboundTag(id),
    server,
    server_port: port
  };
  if (u.username) outbound.username = safeDecodeUri(u.username);
  if (u.password) outbound.password = safeDecodeUri(u.password);
  return { id, name, type: protocol, server, port, outbound };
}

function parseShareLine(line) {
  const s = line.trim();
  if (!s) return null;
  try {
    if (/^vmess:\/\//i.test(s)) return parseVmessUri(s);
    if (/^vless:\/\//i.test(s)) return parseVlessOrTrojanUri(s, 'vless');
    if (/^trojan:\/\//i.test(s)) return parseVlessOrTrojanUri(s, 'trojan');
    if (/^ss:\/\//i.test(s)) return parseSsUri(s);
    if (/^(hysteria2|hy2):\/\//i.test(s)) return parseHysteria2Uri(s);
    if (/^tuic:\/\//i.test(s)) return parseTuicUri(s);
    if (/^socks5?:\/\//i.test(s)) return parseSimpleProxyUri(s, 'socks');
    if (/^https?:\/\//i.test(s) && s.includes(':')) {
      const u = new URL(s);
      if (u.port) return parseSimpleProxyUri(s, 'http');
    }
  } catch { }
  return null;
}

function parseInlineYamlObj(text) {
  // 解析 Clash 单行对象：{name: "...", type: vmess, server: 1.2.3.4, port: 443, ...}
  const inner = text.trim().replace(/^-\s*/, '').replace(/^\{/, '').replace(/\}$/, '');
  const obj = {};
  let i = 0;
  while (i < inner.length) {
    while (i < inner.length && (inner[i] === ' ' || inner[i] === ',')) i++;
    if (i >= inner.length) break;
    const colon = inner.indexOf(':', i);
    if (colon < 0) break;
    const key = inner.slice(i, colon).trim();
    i = colon + 1;
    while (i < inner.length && inner[i] === ' ') i++;
    let val = '';
    if (inner[i] === '"' || inner[i] === "'") {
      const q = inner[i++];
      const end = inner.indexOf(q, i);
      val = end >= 0 ? inner.slice(i, end) : inner.slice(i);
      i = end >= 0 ? end + 1 : inner.length;
    } else if (inner[i] === '{' || inner[i] === '[') {
      const open = inner[i];
      const close = open === '{' ? '}' : ']';
      let depth = 0;
      const start = i;
      while (i < inner.length) {
        if (inner[i] === open) depth++;
        else if (inner[i] === close && --depth === 0) { i++; break; }
        i++;
      }
      val = inner.slice(start, i);
      try { val = JSON.parse(val.replace(/([a-zA-Z0-9_-]+)\s*:/g, '"$1":')); } catch { }
    } else {
      const comma = inner.indexOf(',', i);
      val = (comma >= 0 ? inner.slice(i, comma) : inner.slice(i)).trim();
      i = comma >= 0 ? comma + 1 : inner.length;
      if (val === 'true') val = true;
      else if (val === 'false') val = false;
      else if (/^\d+$/.test(val)) val = Number(val);
    }
    if (key) obj[key] = val;
  }
  return obj;
}

function clashProxyToNode(p) {
  if (!p || !p.type || !p.server || !p.port) return null;
  const type = String(p.type).toLowerCase();
  const server = String(p.server).trim();
  const port = Number(p.port);
  const name = String(p.name || `${server}:${port}`).trim();
  if (!server || !port) return null;

  const id = makeNodeId(type, server, port, name);
  const tag = normalizeOutboundTag(id);
  const sni = p.servername || p.sni || server;
  const insecure = Boolean(p['skip-cert-verify']);
  const fp = p['client-fingerprint'] || '';

  if (type === 'ss' || type === 'shadowsocks') {
    return {
      id, name, type: 'ss', server, port,
      outbound: { type: 'shadowsocks', tag, server, server_port: port, method: p.cipher || p.method || 'aes-256-gcm', password: String(p.password || '') }
    };
  }
  if (type === 'vmess') {
    const out = { type: 'vmess', tag, server, server_port: port, uuid: String(p.uuid || ''), security: p.cipher || 'auto', alter_id: Number(p.alterId) || 0 };
    const tls = buildTlsBlock(Boolean(p.tls), sni, insecure, p.alpn || null, null, fp);
    if (tls) out.tls = tls;
    const wsOpts = p['ws-opts'] || {};
    const tr = buildTransportBlock(p.network, wsOpts?.headers?.Host || p.servername, wsOpts?.path, p['grpc-opts']?.['grpc-service-name']);
    if (tr) out.transport = tr;
    return { id, name, type: 'vmess', server, port, outbound: out };
  }
  if (type === 'vless') {
    const out = { type: 'vless', tag, server, server_port: port, uuid: String(p.uuid || '') };
    if (p.flow) out.flow = p.flow;
    const reality = p['reality-opts'] ? { public_key: p['reality-opts']['public-key'] || '', short_id: p['reality-opts']['short-id'] || '' } : null;
    const tls = buildTlsBlock(Boolean(p.tls || reality), sni, insecure, p.alpn || null, reality, fp);
    if (tls) out.tls = tls;
    const wsOpts = p['ws-opts'] || {};
    const tr = buildTransportBlock(p.network, wsOpts?.headers?.Host, wsOpts?.path, p['grpc-opts']?.['grpc-service-name']);
    if (tr) out.transport = tr;
    return { id, name, type: 'vless', server, port, outbound: out };
  }
  if (type === 'trojan') {
    const out = { type: 'trojan', tag, server, server_port: port, password: String(p.password || '') };
    const tls = buildTlsBlock(true, sni, insecure, p.alpn || null, null, fp);
    if (tls) out.tls = tls;
    const wsOpts = p['ws-opts'] || {};
    const tr = buildTransportBlock(p.network, wsOpts?.headers?.Host, wsOpts?.path, p['grpc-opts']?.['grpc-service-name']);
    if (tr) out.transport = tr;
    return { id, name, type: 'trojan', server, port, outbound: out };
  }
  if (type === 'hysteria2' || type === 'hy2') {
    const out = { type: 'hysteria2', tag, server, server_port: port, password: String(p.password || ''), tls: buildTlsBlock(true, sni, insecure, null, null, '') };
    if (p.obfs && p['obfs-password']) out.obfs = { type: p.obfs, password: p['obfs-password'] };
    return { id, name, type: 'hy2', server, port, outbound: out };
  }
  if (type === 'tuic') {
    return {
      id, name, type: 'tuic', server, port,
      outbound: { type: 'tuic', tag, server, server_port: port, uuid: String(p.uuid || ''), password: String(p.password || ''), congestion_control: p['congestion-controller'] || 'bbr', tls: buildTlsBlock(true, sni, insecure, p.alpn || ['h3'], null, '') }
    };
  }
  if (type === 'socks5' || type === 'http') {
    const out = { type: type === 'socks5' ? 'socks' : 'http', tag, server, server_port: port };
    if (p.username) out.username = String(p.username);
    if (p.password) out.password = String(p.password);
    return { id, name, type: out.type, server, port, outbound: out };
  }
  return null;
}

function parseClashYaml(text) {
  const lines = text.split(/\r?\n/);
  const nodes = [];
  let inProxies = false;
  let proxiesIndent = -1;
  let curObj = null;

  const flushCur = () => {
    if (curObj) {
      const n = clashProxyToNode(curObj);
      if (n) nodes.push(n);
      curObj = null;
    }
  };

  for (const rawLine of lines) {
    const line = rawLine.replace(/\t/g, '  ');
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const indent = line.search(/\S/);

    if (/^proxies\s*:\s*$/i.test(trimmed)) {
      flushCur();
      inProxies = true;
      proxiesIndent = indent;
      continue;
    }
    if (inProxies && indent <= proxiesIndent && !trimmed.startsWith('-')) {
      flushCur();
      inProxies = false;
      continue;
    }
    if (!inProxies) continue;

    if (trimmed.startsWith('- {')) {
      flushCur();
      const n = clashProxyToNode(parseInlineYamlObj(trimmed));
      if (n) nodes.push(n);
      continue;
    }
    if (trimmed.startsWith('- ')) {
      flushCur();
      curObj = {};
      const rest = trimmed.slice(2).trim();
      const colon = rest.indexOf(':');
      if (colon > 0) {
        const k = rest.slice(0, colon).trim();
        let v = rest.slice(colon + 1).trim().replace(/^["']|["']$/g, '');
        if (v === 'true') v = true;
        else if (v === 'false') v = false;
        else if (/^\d+$/.test(v)) v = Number(v);
        curObj[k] = v;
      }
      continue;
    }
    if (curObj) {
      const colon = trimmed.indexOf(':');
      if (colon > 0) {
        const k = trimmed.slice(0, colon).trim();
        let v = trimmed.slice(colon + 1).trim().replace(/^["']|["']$/g, '');
        if (v === 'true') v = true;
        else if (v === 'false') v = false;
        else if (/^\d+$/.test(v)) v = Number(v);
        curObj[k] = v;
      }
    }
  }
  flushCur();
  return nodes;
}

function parseJsonConfig(text) {
  const json = JSON.parse(text);
  const outbounds = Array.isArray(json.outbounds) ? json.outbounds : (Array.isArray(json) ? json : []);
  const nodes = [];
  const skipTypes = new Set(['direct', 'block', 'dns', 'selector', 'urltest', 'url-test', 'freedom', 'blackhole']);

  for (const ob of outbounds) {
    if (!ob || !ob.type) continue;
    const type = String(ob.type).toLowerCase();
    if (skipTypes.has(type)) continue;

    // sing-box outbound 格式
    if (ob.server && ob.server_port) {
      const name = String(ob.tag || `${ob.server}:${ob.server_port}`).trim();
      const id = makeNodeId(type, ob.server, ob.server_port, name);
      const clone = JSON.parse(JSON.stringify(ob));
      clone.tag = normalizeOutboundTag(id);
      nodes.push({ id, name, type, server: ob.server, port: Number(ob.server_port), outbound: clone });
      continue;
    }

    // V2Ray / Xray outbound 格式 (settings.vnext / settings.servers)
    const vnext = ob.settings?.vnext?.[0];
    const srv = ob.settings?.servers?.[0];
    if (vnext && vnext.address && vnext.port) {
      const u = vnext.users?.[0] || {};
      const name = String(ob.tag || `${vnext.address}:${vnext.port}`).trim();
      const id = makeNodeId(type, vnext.address, vnext.port, name);
      const ss = ob.streamSettings || {};
      const out = {
        type,
        tag: normalizeOutboundTag(id),
        server: vnext.address,
        server_port: Number(vnext.port),
        uuid: u.id || ''
      };
      if (type === 'vmess') {
        out.security = u.security || 'auto';
        out.alter_id = Number(u.alterId) || 0;
      }
      if (u.flow) out.flow = u.flow;
      const tlsOn = ss.security === 'tls' || ss.security === 'reality';
      const sni = ss.tlsSettings?.serverName || ss.realitySettings?.serverName || vnext.address;
      const reality = ss.security === 'reality' ? { public_key: ss.realitySettings?.publicKey || '', short_id: ss.realitySettings?.shortId || '' } : null;
      const tls = buildTlsBlock(tlsOn, sni, Boolean(ss.tlsSettings?.allowInsecure), ss.tlsSettings?.alpn, reality, ss.tlsSettings?.fingerprint || ss.realitySettings?.fingerprint || '');
      if (tls) out.tls = tls;
      const tr = buildTransportBlock(ss.network, ss.wsSettings?.headers?.Host, ss.wsSettings?.path, ss.grpcSettings?.serviceName);
      if (tr) out.transport = tr;
      nodes.push({ id, name, type, server: vnext.address, port: Number(vnext.port), outbound: out });
    } else if (srv && srv.address && srv.port) {
      const name = String(ob.tag || `${srv.address}:${srv.port}`).trim();
      const id = makeNodeId(type, srv.address, srv.port, name);
      const out = { type: type === 'shadowsocks' ? 'shadowsocks' : type, tag: normalizeOutboundTag(id), server: srv.address, server_port: Number(srv.port) };
      if (srv.password) out.password = srv.password;
      if (srv.method) out.method = srv.method;
      nodes.push({ id, name, type: type === 'shadowsocks' ? 'ss' : type, server: srv.address, port: Number(srv.port), outbound: out });
    }
  }
  return nodes;
}

function dedupeNodes(nodes) {
  const seen = new Set();
  const out = [];
  for (const n of nodes) {
    if (!n || !n.id || seen.has(n.id)) continue;
    seen.add(n.id);
    out.push(n);
  }
  return out;
}

export function detectProxyInputFormat(raw) {
  const text = String(raw || '').trim();
  if (!text) return { format: 'empty', label: '等待输入内容' };
  const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  if (lines.length === 1 && /^https?:\/\/\S+$/i.test(lines[0]) && !lines[0].includes('#')) {
    return { format: 'subscription-url', label: '订阅链接 (URL)' };
  }
  if (lines.some(l => /^(vmess|vless|trojan|ss|hysteria2|hy2|tuic|socks5?):\/\//i.test(l))) {
    return { format: 'share-links', label: '节点分享链接' };
  }
  if (text.startsWith('{') || text.startsWith('[')) {
    return { format: 'json', label: 'sing-box / V2Ray JSON' };
  }
  if (/^proxies\s*:/m.test(text) || /^\s*-\s*\{.*type\s*:/m.test(text)) {
    return { format: 'clash-yaml', label: 'Clash / Mihomo YAML' };
  }
  if (/^[A-Za-z0-9+/=_\-\r\n]+$/.test(text) && text.length >= 16) {
    return { format: 'base64', label: 'Base64 订阅文本' };
  }
  return { format: 'unknown', label: '未识别格式' };
}

export function parseProxyContent(raw) {
  const text = String(raw || '').trim();
  if (!text) return { format: 'empty', nodes: [] };
  const detected = detectProxyInputFormat(text);

  if (detected.format === 'json') {
    try {
      return { format: 'json', nodes: dedupeNodes(parseJsonConfig(text)) };
    } catch { }
  }
  if (detected.format === 'clash-yaml') {
    const nodes = dedupeNodes(parseClashYaml(text));
    if (nodes.length > 0) return { format: 'clash-yaml', nodes };
  }
  if (detected.format === 'share-links') {
    const nodes = dedupeNodes(text.split(/\r?\n/).map(parseShareLine).filter(Boolean));
    return { format: 'share-links', nodes };
  }
  if (detected.format === 'base64') {
    try {
      const decoded = decodeBase64Utf8(text.replace(/\s+/g, ''));
      const subNodes = decoded.split(/\r?\n/).map(parseShareLine).filter(Boolean);
      if (subNodes.length > 0) return { format: 'base64', nodes: dedupeNodes(subNodes) };
      if (/^proxies\s*:/m.test(decoded)) {
        return { format: 'clash-yaml', nodes: dedupeNodes(parseClashYaml(decoded)) };
      }
    } catch { }
  }
  // 兜底尝试按行解析分享链接
  const fallback = dedupeNodes(text.split(/\r?\n/).map(parseShareLine).filter(Boolean));
  return { format: detected.format, nodes: fallback };
}

export function parseSubscriptionUserinfo(headerVal) {
  const s = String(headerVal || '');
  if (!s) return null;
  const pick = (k) => {
    const m = s.match(new RegExp(`${k}=([0-9]+)`, 'i'));
    return m ? Number(m[1]) : 0;
  };
  const upload = pick('upload');
  const download = pick('download');
  const total = pick('total');
  const expire = pick('expire');
  return {
    usedBytes: upload + download,
    totalBytes: total,
    remainBytes: total > 0 ? Math.max(0, total - upload - download) : 0,
    expireTs: expire > 0 ? expire * 1000 : 0
  };
}

export function extractSubscriptionTitle(headers, subUrl = '') {
  const map = {};
  if (headers && typeof headers === 'object') {
    for (const [k, v] of Object.entries(headers)) {
      map[String(k).toLowerCase()] = String(v || '').trim();
    }
  }
  const pt = map['profile-title'] || '';
  if (pt) {
    let title = pt;
    if (/^base64:/i.test(pt)) {
      try {
        title = decodeBase64Utf8(pt.slice(7)).replace(/\0/g, '').trim();
      } catch {
        title = '';
      }
    } else {
      try { title = decodeURIComponent(pt); } catch { }
    }
    if (title && !/[\uFFFD]/.test(title)) return title;
  }
  const cd = map['content-disposition'] || '';
  if (cd) {
    let rawName = '';
    const mStar = cd.match(/filename\*\s*=\s*(?:UTF-8''|utf-8'')([^;\r\n]+)/i);
    if (mStar?.[1]) {
      try { rawName = decodeURIComponent(mStar[1].trim().replace(/^["']|["']$/g, '')); } catch { rawName = mStar[1]; }
    } else {
      const mPlain = cd.match(/filename\s*=\s*("?)([^";\r\n]+)\1/i);
      if (mPlain?.[2]) {
        try { rawName = decodeURIComponent(mPlain[2].trim()); } catch { rawName = mPlain[2].trim(); }
      }
    }
    rawName = rawName.replace(/\.(?:ya?ml|txt|json|conf)$/i, '').trim();
    if (rawName && !/[\uFFFD]/.test(rawName)) return rawName;
  }
  try { return new URL(subUrl).hostname; } catch { return '订阅分组'; }
}

export function isPriorityNodeDegraded(sp, allNodes) {
  if (!sp || sp.selectPolicy !== 'priority' || !sp.priorityNodeId) return false;
  const list = Array.isArray(allNodes) ? allNodes : getAllSidecarNodes(sp);
  const pNode = list.find(n => n.id === sp.priorityNodeId);
  if (!pNode) return true;
  if (typeof pNode.latencyMs !== 'number') return false;
  if (pNode.latencyMs < 0) return true;
  const healthy = list.filter(n => n.id !== sp.priorityNodeId && typeof n.latencyMs === 'number' && n.latencyMs > 0);
  if (healthy.length === 0) return false;
  const bestLat = Math.min(...healthy.map(n => n.latencyMs));
  return pNode.latencyMs > 450 && (pNode.latencyMs - bestLat) >= 200;
}

export function normalizeSidecarProxyState(rawSp) {
  const sp = rawSp && typeof rawSp === 'object' ? rawSp : {};
  let groups = Array.isArray(sp.groups) ? sp.groups.map(g => ({
    id: g.id || `grp_${Date.now().toString(36)}`,
    name: g.name || '代理分组',
    type: g.type === 'subscription' ? 'subscription' : 'manual',
    url: g.url || '',
    updatedAt: g.updatedAt || Date.now(),
    info: g.info || null,
    collapsed: Boolean(g.collapsed),
    nodes: Array.isArray(g.nodes) ? g.nodes : []
  })) : [];

  // 兼容旧版扁平结构迁移
  if (groups.length === 0 && Array.isArray(sp.nodes) && sp.nodes.length > 0) {
    const oldSub = Array.isArray(sp.subscriptions) && sp.subscriptions[0] ? sp.subscriptions[0] : null;
    groups.push({
      id: oldSub?.id || 'grp_legacy',
      name: oldSub?.name || (oldSub?.url ? (() => { try { return new URL(oldSub.url).hostname; } catch { return '导入订阅'; } })() : '自建 / 手动导入'),
      type: oldSub?.url ? 'subscription' : 'manual',
      url: oldSub?.url || '',
      updatedAt: oldSub?.updatedAt || Date.now(),
      info: oldSub?.info || null,
      collapsed: false,
      nodes: sp.nodes
    });
  }

  return {
    enabled: Boolean(sp.enabled),
    mode: sp.mode === 'global' ? 'global' : 'smart',
    selectPolicy: ['auto', 'priority', 'manual'].includes(sp.selectPolicy) ? sp.selectPolicy : 'auto',
    port: Number(sp.port) || 17890,
    autoStart: sp.autoStart !== false,
    priorityNodeId: sp.priorityNodeId || '',
    activeNodeId: sp.activeNodeId || '',
    groups,
    sourceRules: sp.sourceRules && typeof sp.sourceRules === 'object' ? sp.sourceRules : {},
    nodePortMap: sp.nodePortMap && typeof sp.nodePortMap === 'object' ? sp.nodePortMap : {}
  };
}

export function getAllSidecarNodes(sp) {
  const norm = normalizeSidecarProxyState(sp);
  const out = [];
  for (const g of norm.groups) {
    for (const n of (g.nodes || [])) {
      if (n && n.id) out.push({ ...n, groupId: g.id, groupName: g.name });
    }
  }
  return out;
}

export function buildSingBoxConfig(rawSp, legacyActiveId, legacyOpts) {
  // 兼容旧签名 buildSingBoxConfig(nodesArray, activeNodeId, { port })
  let sp;
  if (Array.isArray(rawSp)) {
    sp = normalizeSidecarProxyState({
      port: legacyOpts?.port || 17890,
      selectPolicy: 'manual',
      activeNodeId: legacyActiveId || '',
      groups: [{ id: 'grp_tmp', name: '默认', type: 'manual', nodes: rawSp }]
    });
  } else {
    sp = normalizeSidecarProxyState(rawSp);
  }

  const basePort = Number(sp.port) || 17890;
  const allNodes = getAllSidecarNodes(sp);
  if (allNodes.length === 0) {
    throw new Error('没有可用的代理节点');
  }

  const uniqueOutbounds = [];
  const tagByNodeId = new Map();
  const seenTag = new Set();
  for (const n of allNodes) {
    if (!n.outbound) continue;
    const clone = JSON.parse(JSON.stringify(n.outbound));
    const tag = clone.tag || normalizeOutboundTag(n.id);
    clone.tag = tag;
    tagByNodeId.set(n.id, tag);
    if (!seenTag.has(tag)) {
      seenTag.add(tag);
      uniqueOutbounds.push(clone);
    }
  }
  const allTags = uniqueOutbounds.map(o => o.tag);
  if (allTags.length === 0) throw new Error('没有有效的节点配置');

  const urlTestGroup = {
    type: 'urltest',
    tag: 'auto-best',
    outbounds: allTags,
    url: 'https://www.gstatic.com/generate_204',
    interval: '5m',
    tolerance: 50
  };

  let mainFinal = 'auto-best';
  if (sp.selectPolicy === 'priority' && sp.priorityNodeId && tagByNodeId.has(sp.priorityNodeId)) {
    mainFinal = isPriorityNodeDegraded(sp, allNodes) ? 'auto-best' : tagByNodeId.get(sp.priorityNodeId);
  } else if (sp.selectPolicy === 'manual' && sp.activeNodeId && tagByNodeId.has(sp.activeNodeId)) {
    mainFinal = tagByNodeId.get(sp.activeNodeId);
  }

  const autoPort = basePort + 1;
  const inbounds = [
    {
      type: 'mixed',
      tag: 'mixed-main',
      listen: '127.0.0.1',
      listen_port: basePort
    },
    {
      type: 'mixed',
      tag: 'mixed-auto',
      listen: '127.0.0.1',
      listen_port: autoPort
    }
  ];
  const rules = [
    {
      inbound: ['mixed-auto'],
      outbound: 'auto-best'
    }
  ];
  const nodePortMap = { __AUTO__: autoPort };
  let nextPort = basePort + 2;

  for (const rule of Object.values(sp.sourceRules || {})) {
    if (rule?.mode === 'node' && rule.nodeId && tagByNodeId.has(rule.nodeId) && !nodePortMap[rule.nodeId]) {
      const p = nextPort++;
      const inTag = `mixed_${rule.nodeId}`;
      nodePortMap[rule.nodeId] = p;
      inbounds.push({
        type: 'mixed',
        tag: inTag,
        listen: '127.0.0.1',
        listen_port: p
      });
      rules.push({
        inbound: [inTag],
        outbound: tagByNodeId.get(rule.nodeId)
      });
    }
  }

  const cfg = {
    log: { level: 'warn' },
    inbounds,
    outbounds: [
      urlTestGroup,
      ...uniqueOutbounds,
      { type: 'direct', tag: 'direct' }
    ],
    route: {
      rules,
      final: mainFinal
    }
  };
  const configJson = JSON.stringify(cfg, null, 2);
  if (Array.isArray(rawSp)) return configJson;
  return { configJson, nodePortMap };
}

export function resolveProxyUrlForSource(rawSp, fallbackHttpProxy, sourceId = '') {
  const sp = normalizeSidecarProxyState(rawSp);
  if (!sp.enabled) return fallbackHttpProxy || undefined;
  const rule = sourceId ? sp.sourceRules?.[sourceId] : null;
  if (rule?.mode === 'direct') return '__DIRECT__';
  if (rule?.mode === 'node' && rule.nodeId && sp.nodePortMap?.[rule.nodeId]) {
    if (sp.selectPolicy === 'priority' && rule.nodeId === sp.priorityNodeId && isPriorityNodeDegraded(sp) && sp.nodePortMap?.__AUTO__) {
      return `http://127.0.0.1:${sp.nodePortMap.__AUTO__}`;
    }
    return `http://127.0.0.1:${sp.nodePortMap[rule.nodeId]}`;
  }
  if (rule?.mode === 'auto') {
    const port = sp.nodePortMap?.__AUTO__ || sp.port || 17890;
    return `http://127.0.0.1:${port}`;
  }
  return undefined;
}
