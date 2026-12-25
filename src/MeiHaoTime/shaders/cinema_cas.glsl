//!HOOK MAIN
//!BIND HOOKED
//!DESC MeiHaoTime Cinema Contrast Adaptive Sharpening (CAS-style)

vec4 hook() {
    vec2 pt = HOOKED_pt;
    vec4 center = HOOKED_tex(HOOKED_pos);
    vec3 a = HOOKED_tex(HOOKED_pos + vec2(-pt.x, -pt.y)).rgb;
    vec3 b = HOOKED_tex(HOOKED_pos + vec2(0.0, -pt.y)).rgb;
    vec3 c = HOOKED_tex(HOOKED_pos + vec2(pt.x, -pt.y)).rgb;
    vec3 d = HOOKED_tex(HOOKED_pos + vec2(-pt.x, 0.0)).rgb;
    vec3 e = center.rgb;
    vec3 f = HOOKED_tex(HOOKED_pos + vec2(pt.x, 0.0)).rgb;
    vec3 g = HOOKED_tex(HOOKED_pos + vec2(-pt.x, pt.y)).rgb;
    vec3 h = HOOKED_tex(HOOKED_pos + vec2(0.0, pt.y)).rgb;
    vec3 i = HOOKED_tex(HOOKED_pos + vec2(pt.x, pt.y)).rgb;

    vec3 mn = min(min(min(d, e), min(f, b)), h);
    vec3 mx = max(max(max(d, e), max(f, b)), h);
    vec3 mn2 = min(mn, min(min(a, c), min(g, i)));
    vec3 mx2 = max(mx, max(max(a, c), max(g, i)));
    mn = (mn + mn2) * 0.5;
    mx = (mx + mx2) * 0.5;

    vec3 rcpM = 1.0 / max(mx, vec3(1e-5));
    vec3 amp = clamp(min(mn, 1.0 - mx) * rcpM, 0.0, 1.0);
    amp = sqrt(amp);

    float sharpness = 0.88;
    vec3 w = amp * (-1.0 / mix(8.0, 5.0, sharpness));
    vec3 outRgb = (e + (b + d + f + h) * w) / (1.0 + 4.0 * w);
    vec3 localAvg = (b + d + f + h) * 0.25;
    outRgb = outRgb + (outRgb - localAvg) * 0.14;
    return vec4(clamp(outRgb, 0.0, 1.0), center.a);
}
