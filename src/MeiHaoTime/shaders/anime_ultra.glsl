//!HOOK MAIN
//!BIND HOOKED
//!DESC MeiHaoTime Anime Ultra Denoise & Line Reconstruction

vec4 hook() {
    vec2 pt = HOOKED_pt;
    vec4 c = HOOKED_tex(HOOKED_pos);
    vec3 n = HOOKED_tex(HOOKED_pos + vec2(0.0, -pt.y)).rgb;
    vec3 s = HOOKED_tex(HOOKED_pos + vec2(0.0, pt.y)).rgb;
    vec3 w = HOOKED_tex(HOOKED_pos + vec2(-pt.x, 0.0)).rgb;
    vec3 e = HOOKED_tex(HOOKED_pos + vec2(pt.x, 0.0)).rgb;
    vec3 nw = HOOKED_tex(HOOKED_pos + vec2(-pt.x, -pt.y)).rgb;
    vec3 ne = HOOKED_tex(HOOKED_pos + vec2(pt.x, -pt.y)).rgb;
    vec3 sw = HOOKED_tex(HOOKED_pos + vec2(-pt.x, pt.y)).rgb;
    vec3 se = HOOKED_tex(HOOKED_pos + vec2(pt.x, pt.y)).rgb;

    // Edge-preserving light denoise on flat regions
    vec3 ringAvg = (n + s + w + e) * 0.15 + (nw + ne + sw + se) * 0.10;
    float edgeMag = length(n - s) + length(w - e);
    float flatWeight = clamp(1.0 - edgeMag * 2.8, 0.0, 0.42);
    vec3 base = mix(c.rgb, ringAvg, flatWeight);

    // Strong line reconstruction + overshoot clamp
    vec3 minN = min(min(n, s), min(w, e));
    vec3 maxN = max(max(n, s), max(w, e));
    float lum = dot(base, vec3(0.2126, 0.7152, 0.0722));
    float ringLum = dot(ringAvg, vec3(0.2126, 0.7152, 0.0722));
    float lineBoost = clamp((ringLum - lum) * 3.0, 0.0, 0.28);

    vec3 sharp = base + (base - ringAvg) * 0.85 - vec3(lineBoost);
    sharp = clamp(sharp, minN * 0.90, maxN * 1.08);
    return vec4(clamp(sharp, 0.0, 1.0), c.a);
}
