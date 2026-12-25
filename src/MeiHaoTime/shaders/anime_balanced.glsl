//!HOOK MAIN
//!BIND HOOKED
//!DESC MeiHaoTime Anime Balanced Line & Detail Enhance

vec4 hook() {
    vec2 pt = HOOKED_pt;
    vec4 c = HOOKED_tex(HOOKED_pos);
    vec3 n = HOOKED_tex(HOOKED_pos + vec2(0.0, -pt.y)).rgb;
    vec3 s = HOOKED_tex(HOOKED_pos + vec2(0.0, pt.y)).rgb;
    vec3 w = HOOKED_tex(HOOKED_pos + vec2(-pt.x, 0.0)).rgb;
    vec3 e = HOOKED_tex(HOOKED_pos + vec2(pt.x, 0.0)).rgb;

    vec3 avg = (n + s + w + e) * 0.25;
    vec3 diff = c.rgb - avg;
    float lum = dot(c.rgb, vec3(0.2126, 0.7152, 0.0722));
    float avgLum = dot(avg, vec3(0.2126, 0.7152, 0.0722));

    // Noticeable line darkening + edge crispness without harsh ringing
    float darkLine = clamp((avgLum - lum) * 2.2, 0.0, 0.18);
    vec3 sharpened = clamp(c.rgb + diff * 0.55 - vec3(darkLine), 0.0, 1.0);
    return vec4(sharpened, c.a);
}
