// Refraction shader adapted from the supplied LensClock component.
const VERT = `attribute vec2 aPos;void main(){gl_Position=vec4(aPos,0.0,1.0);}`

const FRAG = `
precision highp float;
uniform sampler2D uTex;
uniform vec2 uRes;
uniform float uScale;
uniform float uA;
uniform vec3 uHover;
uniform vec3 uInk;
uniform float uTexN;
uniform vec2 uHands;
const float PI = 3.14159265;

vec2 toSrc(vec2 p) {
  vec2 d = p - uHover.xy;
  p -= d * uHover.z * exp(-dot(d, d) * 4.9);
  float r = length(p);
  float rc = min(r, 1.0);
  float s = uA > 0.001 ? sin(rc * uA) / sin(uA) : rc;
  return r > 1e-6 ? p * (s / r) : p;
}

float wrapd(float a, float c) { return mod(a - c + PI, 2.0 * PI) - PI; }
float hand(vec2 p, float angle, float reach, float width) {
  vec2 tip = vec2(sin(angle), -cos(angle)) * reach;
  float t = clamp(dot(p, tip) / dot(tip, tip), 0.0, 1.0);
  return 1.0 - smoothstep(width - .004, width + .004, length(p - tip * t));
}

void main() {
  vec2 fc = gl_FragCoord.xy;
  vec2 p = vec2(fc.x - uRes.x * 0.5, uRes.y * 0.5 - fc.y) / uScale;
  float rho = length(p);
  if (rho > 1.12) { gl_FragColor = vec4(0.0); return; }

  // Depth-of-field toward the rim: a Vogel disc of taps, each pre-blurred through the mip chain.
  float t = clamp((rho - 0.76) / 0.23, 0.0, 1.0);
  float sig = 0.0003 + 0.016 * pow(t, 1.8);
  float bias = log2(max(1.0, sig * uTexN * 0.18));
  vec2 ink = vec2(0.0);
  float ws = 0.0;
  for (int i = 0; i < 16; i++) {
    float fi = float(i);
    float rr = sqrt((fi + 0.5) / 16.0) * 2.2;
    float th = fi * 2.39996;
    float w = exp(-0.5 * rr * rr);
    ink += texture2D(uTex, toSrc(p + vec2(cos(th), sin(th)) * rr * sig) * 0.5 + 0.5, bias).rg * w;
    ws += w;
  }
  ink /= ws;

  // Dial: black with a soft lift low in the middle, a darker vignette and a faint glass ring.
  float x = rho - 0.62;
  float k = 0.5 * (x + sqrt(x * x + 0.003));
  float base = 0.141 * exp(-4.6 * k);
  vec2 g = (p - vec2(0.0, 0.54)) / vec2(0.345, 0.235);
  float lift = 0.30 * exp(-0.5 * dot(g, g));
  float ring = 0.1 * exp(-0.5 * pow((rho - 0.986) / 0.014, 2.0));
  vec3 c = vec3(base + lift + ring);
  c = mix(c, uInk * 0.74, clamp(ink.g, 0.0, 1.0));
  c = mix(c, uInk, clamp(ink.r, 0.0, 1.0));
  vec2 dial = toSrc(p);
  c = mix(c, vec3(.94), hand(dial, uHands.x, .48, .019));
  c = mix(c, uInk, hand(dial, uHands.y, .69, .012));
  c = mix(c, vec3(.94), 1.0 - smoothstep(.023, .031, length(dial)));
  float es = max(sig, 0.004);
  float inside = 1.0 - smoothstep(1.009 - 1.8 * es, 1.009 + 1.8 * es, rho);
  vec4 col = vec4(c * inside, inside);

  // Light caught by the glass: a glow off the lower right rim and a haze inside the upper left.
  float ang = atan(p.x, -p.y);
  float dA = wrapd(ang, radians(145.0)) / radians(18.0);
  float lobeA = exp(-0.5 * dA * dA) * smoothstep(0.962, 0.995, rho) * (1.0 - smoothstep(0.995, 1.095, rho)) * 0.5;
  float dB = wrapd(ang, radians(328.0)) / radians(22.0);
  float lobeB = exp(-0.5 * dB * dB) * pow(smoothstep(0.82, 0.975, rho), 1.5) * (1.0 - smoothstep(0.975, 1.03, rho)) * 0.4;
  float L = lobeA + lobeB;
  col.rgb = col.rgb + L * (1.0 - col.rgb);
  col.a = col.a + L * (1.0 - col.a);
  gl_FragColor = col;
}
`

export function mountLens(canvas) {
  const preference = matchMedia('(prefers-reduced-motion: reduce)');
  const panel = canvas.closest('.home-hero');
  if (!panel || !('IntersectionObserver' in window)) return;
  let draw;
  let visible = false;
  let frame = 0;
  let tick;
  let pointer = [0, 0, 0];

  function refresh() {
    if (!visible || preference.matches || document.hidden || frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      if (!visible || preference.matches || document.hidden) return;
      if (draw === undefined) draw = setupLens(canvas);
      if (draw) {
        draw(pointer);
        canvas.hidden = false;
        clearTimeout(tick);
        tick = setTimeout(refresh, 60000 - Date.now() % 60000);
      }
    });
  }

  new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    if (!visible) clearTimeout(tick);
    refresh();
  }).observe(panel);

  preference.addEventListener('change', () => {
    canvas.hidden = preference.matches;
    refresh();
  });
  document.addEventListener('visibilitychange', refresh);
  panel.addEventListener('pointermove', (event) => {
    if (canvas.hidden || event.pointerType === 'touch') return;
    const box = canvas.getBoundingClientRect();
    const x = ((event.clientX - box.left) / box.width - .5) * 2;
    const y = ((event.clientY - box.top) / box.height - .5) * 2;
    pointer = [x, y, Math.hypot(x, y) < 1.25 ? .32 : 0];
    refresh();
  }, { passive: true });
  panel.addEventListener('pointerleave', () => {
    pointer = [0, 0, 0];
    refresh();
  });
  canvas.addEventListener('webglcontextlost', (event) => {
    event.preventDefault();
    canvas.hidden = true;
    draw = null;
  });
  canvas.addEventListener('webglcontextrestored', () => {
    draw = undefined;
    refresh();
  });
}

function setupLens(canvas) {
  const gl = canvas.getContext('webgl', { alpha: true, antialias: false });
  if (!gl) return null;
  const program = gl.createProgram();
  for (const [type, code] of [[gl.VERTEX_SHADER, VERT], [gl.FRAGMENT_SHADER, FRAG]]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, code);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) return null;
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const position = gl.getAttribLocation(program, 'aPos');
  gl.enableVertexAttribArray(position);
  gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);

  const source = document.createElement('canvas');
  source.width = source.height = 512;
  const ctx = source.getContext('2d');
  if (!ctx) return null;
  ctx.translate(256, 256);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = '28px Georgia';
  for (let i = 0; i < 60; i++) {
    const angle = i * Math.PI / 30;
    const x = Math.sin(angle);
    const y = -Math.cos(angle);
    ctx.strokeStyle = '#00ff00';
    ctx.lineWidth = i % 5 ? 2 : 4;
    ctx.beginPath();
    ctx.moveTo(x * 225, y * 225);
    ctx.lineTo(x * 238, y * 238);
    ctx.stroke();
    if (i % 5 === 0) {
      ctx.fillStyle = '#ff0000';
      ctx.fillText(String(i / 5 || 12), x * 185, y * 185);
    }
  }

  gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
  gl.generateMipmap(gl.TEXTURE_2D);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

  const uniform = (name) => gl.getUniformLocation(program, name);
  const hover = uniform('uHover');
  const hands = uniform('uHands');
  gl.uniform1i(uniform('uTex'), 0);
  gl.uniform1f(uniform('uTexN'), source.width);
  gl.uniform2f(uniform('uRes'), canvas.width, canvas.height);
  gl.uniform1f(uniform('uScale'), canvas.width * .44);
  gl.uniform1f(uniform('uA'), 1.43);
  gl.uniform3f(uniform('uInk'), .82, .89, 1);
  gl.viewport(0, 0, canvas.width, canvas.height);
  return (point) => {
    const now = new Date();
    const minutes = now.getMinutes();
    gl.uniform2f(hands, (now.getHours() + minutes / 60) * Math.PI / 6, minutes * Math.PI / 30);
    gl.uniform3fv(hover, point);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };
}
