const TAU = Math.PI * 2;
const CYLINDER_RADIUS = 1.16;
const ANGULAR_FILL = 0.992;
const RING_STEP = 1.45;
const TILE_DEPTH = RING_STEP * 0.994;
const ARC_SEGMENTS = 8;
const FLOATS_PER_VERTEX = 7; // x, y, z, u, v, tileU, tileV
const SHELL_RADIUS = CYLINDER_RADIUS + .015;
const SHELL_RINGS = 32;
const SHELL_SLICES = 28;

export function isSoftwareRenderer(device) {
  return typeof device === 'string' && /swiftshader|llvmpipe|softpipe|software rasterizer/i.test(device);
}

const TILE_VERT_SRC = `
attribute vec3 aPos;
attribute vec2 aUv;
attribute vec2 aTileUv;
uniform mat4 uProj;
uniform mat4 uView;
varying vec2 vUv;
varying vec2 vTileUv;
varying float vDepth;
void main() {
  vec4 viewPos = uView * vec4(aPos, 1.0);
  vDepth = -viewPos.z;
  vUv = aUv;
  vTileUv = aTileUv;
  gl_Position = uProj * viewPos;
}
`;

const TILE_FRAG_SRC = `
precision mediump float;
uniform sampler2D uAtlas;
uniform float uReveal;
varying vec2 vUv;
varying vec2 vTileUv;
varying float vDepth;
void main() {
  vec4 tex = texture2D(uAtlas, vUv);
  vec2 edge = min(vTileUv, 1.0 - vTileUv);
  float frame = smoothstep(0.0, 0.014, edge.x) * smoothstep(0.0, 0.014, edge.y);
  float shade = 0.90 + 0.10 * frame;
  float nearFade = smoothstep(0.05, 0.20, vDepth);
  float depthFog = exp(-max(0.0, vDepth - 4.5) * 0.045);
  vec3 fogColor = mix(vec3(0.075, 0.082, 0.115), vec3(0.99, 0.96, 0.87), uReveal * 0.72);
  float highlight = smoothstep(0.52, 1.0, max(max(tex.r, tex.g), tex.b));
  vec3 photo = tex.rgb * (0.84 - 0.08 * highlight);
  vec3 lit = mix(fogColor, photo * shade, clamp(depthFog, 0.58, 1.0));
  lit = mix(lit, vec3(1.0, 0.973, 0.89), uReveal * uReveal * 0.32);
  gl_FragColor = vec4(lit, nearFade);
}
`;

const SHELL_VERT_SRC = `
attribute vec3 aPos;
uniform mat4 uProj;
uniform mat4 uView;
varying vec3 vWorld;
varying float vDepth;
void main() {
  vec4 viewPos = uView * vec4(aPos, 1.0);
  vWorld = aPos;
  vDepth = -viewPos.z;
  gl_Position = uProj * viewPos;
}
`;

const SHELL_FRAG_SRC = `
precision mediump float;
uniform float uRingStep;
uniform float uReveal;
varying vec3 vWorld;
varying float vDepth;
void main() {
  float rib = 0.5 + 0.5 * cos(vWorld.z * 6.2831853 / uRingStep);
  float depthFade = exp(-max(0.0, vDepth - 1.5) * 0.14);
  vec3 base = vec3(0.039, 0.047, 0.075);
  vec3 accent = vec3(0.095, 0.115, 0.175);
  vec3 color = mix(base, accent, smoothstep(0.86, 1.0, rib) * 0.35 * depthFade);
  color = mix(color, vec3(0.99, 0.96, 0.88), uReveal * 0.65);
  gl_FragColor = vec4(color, 1.0);
}
`;

const GLOW_VERT_SRC = `
attribute vec2 aPos;
varying vec2 vScreen;
void main() {
  vScreen = aPos;
  gl_Position = vec4(aPos, 0.0, 1.0);
}
`;

const GLOW_FRAG_SRC = `
precision mediump float;
uniform float uAspect;
uniform float uRadius;
uniform float uAlpha;
uniform vec2 uCenter;
varying vec2 vScreen;
void main() {
  vec2 delta = (vScreen - uCenter) * vec2(uAspect, 1.0);
  float dist = length(delta) / max(0.001, uRadius);
  float core = 1.0 - smoothstep(0.0, 1.0, dist);
  float mid = 1.0 - smoothstep(0.0, 0.48, dist);
  vec3 warm = mix(vec3(1.0, 0.961, 0.839), vec3(1.0, 0.992, 0.953), mid);
  float alpha = core * uAlpha;
  gl_FragColor = vec4(warm, alpha);
}
`;

function compileShader(gl, type, source) {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

function createProgram(gl, vertSrc, fragSrc) {
  const vert = compileShader(gl, gl.VERTEX_SHADER, vertSrc);
  const frag = compileShader(gl, gl.FRAGMENT_SHADER, fragSrc);
  if (!vert || !frag) {
    if (vert) gl.deleteShader(vert);
    if (frag) gl.deleteShader(frag);
    return null;
  }
  const program = gl.createProgram();
  if (!program) {
    gl.deleteShader(vert);
    gl.deleteShader(frag);
    return null;
  }
  gl.attachShader(program, vert);
  gl.attachShader(program, frag);
  gl.linkProgram(program);
  gl.deleteShader(vert);
  gl.deleteShader(frag);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    gl.deleteProgram(program);
    return null;
  }
  return program;
}

function setPerspective(out, tanHalfX, tanHalfY, near, far) {
  const nf = 1 / (near - far);
  out[0] = 1 / tanHalfX; out[1] = 0; out[2] = 0; out[3] = 0;
  out[4] = 0; out[5] = 1 / tanHalfY; out[6] = 0; out[7] = 0;
  out[8] = 0; out[9] = 0; out[10] = (far + near) * nf; out[11] = -1;
  out[12] = 0; out[13] = 0; out[14] = 2 * far * near * nf; out[15] = 0;
}

function setLookAtRoll(out, eyeX, eyeY, eyeZ, targetX, targetY, targetZ, roll) {
  let fx = targetX - eyeX;
  let fy = targetY - eyeY;
  let fz = targetZ - eyeZ;
  const fLen = Math.hypot(fx, fy, fz) || 1;
  fx /= fLen; fy /= fLen; fz /= fLen;

  const up0x = -Math.sin(roll);
  const up0y = Math.cos(roll);
  const up0z = 0;

  let rx = fy * up0z - fz * up0y;
  let ry = fz * up0x - fx * up0z;
  let rz = fx * up0y - fy * up0x;
  const rLen = Math.hypot(rx, ry, rz) || 1;
  rx /= rLen; ry /= rLen; rz /= rLen;

  const ux = ry * fz - rz * fy;
  const uy = rz * fx - rx * fz;
  const uz = rx * fy - ry * fx;

  out[0] = rx; out[4] = ry; out[8] = rz; out[12] = -(rx * eyeX + ry * eyeY + rz * eyeZ);
  out[1] = ux; out[5] = uy; out[9] = uz; out[13] = -(ux * eyeX + uy * eyeY + uz * eyeZ);
  out[2] = -fx; out[6] = -fy; out[10] = -fz; out[14] = fx * eyeX + fy * eyeY + fz * eyeZ;
  out[3] = 0; out[7] = 0; out[11] = 0; out[15] = 1;
}

function drawCoverCell(ctx, img, dx, dy, dw, dh, targetAspect) {
  const iw = img.naturalWidth;
  const ih = img.naturalHeight;
  if (!iw || !ih) return;
  const imgAspect = iw / ih;
  let sx = 0;
  let sy = 0;
  let sw = iw;
  let sh = ih;
  if (imgAspect > targetAspect) {
    sw = ih * targetAspect;
    sx = (iw - sw) * 0.5;
  } else {
    sh = iw / targetAspect;
    sy = (ih - sh) * 0.5;
  }
  ctx.drawImage(img, sx, sy, sw, sh, dx, dy, dw, dh);
}

export function distributeRings(count) {
  const ringCount = Math.min(32, Math.max(1, Math.round(count / 8)));
  const base = Math.floor(count / ringCount);
  const extra = count % ringCount;
  const sizes = [];
  for (let r = 0; r < ringCount; r++) {
    sizes.push(base + (r < extra ? 1 : 0));
  }
  return sizes;
}

function buildShellGeometry() {
  const zStart = 2.5;
  const zLength = RING_STEP * 32;
  const zStep = zLength / SHELL_RINGS;
  const vertices = [];
  const indices = [];
  for (let r = 0; r <= SHELL_RINGS; r++) {
    const z = zStart - r * zStep;
    for (let s = 0; s <= SHELL_SLICES; s++) {
      const theta = (s / SHELL_SLICES) * TAU;
      vertices.push(SHELL_RADIUS * Math.cos(theta), SHELL_RADIUS * Math.sin(theta), z);
    }
  }
  const stride = SHELL_SLICES + 1;
  for (let r = 0; r < SHELL_RINGS; r++) {
    for (let s = 0; s < SHELL_SLICES; s++) {
      const a = r * stride + s;
      const b = a + 1;
      const c = a + stride;
      const d = c + 1;
      indices.push(a, c, b, b, c, d);
    }
  }
  return {
    vertices: new Float32Array(vertices),
    indices: new Uint16Array(indices),
    indexCount: indices.length,
  };
}

// One smooth contraction, followed by a flare. Both renderers share this curve.
export function aperture(t) {
  const throat = Math.sin(Math.PI * Math.max(0, Math.min(1, t)));
  return 1.24 - .56 * throat * throat;
}

function wallRadius(boundary, ringCount) {
  // The far wall closes around the vanishing point instead of exposing a cap.
  const taper = Math.min(3, ringCount);
  const remaining = Math.max(0, Math.min(1, (ringCount - boundary) / taper));
  return CYLINDER_RADIUS * (aperture(boundary / ringCount) / 1.24) * Math.max(.008, remaining ** .8);
}

function buildRingMesh(ringIndex, count, slots, ringCount) {
  const vertices = new Float32Array(count * (ARC_SEGMENTS + 1) * 2 * FLOATS_PER_VERTEX);
  const indices = new Uint16Array(count * ARC_SEGMENTS * 6);
  const zNear = -ringIndex * RING_STEP;
  const zFar = zNear - TILE_DEPTH;
  const nearRadius = wallRadius(ringIndex, ringCount);
  const farRadius = wallRadius(ringIndex + 1, ringCount);
  const spacing = TAU / count;
  const stagger = (ringIndex % 2) * spacing * 0.5;
  const halfArc = spacing * ANGULAR_FILL * 0.5;

  let vOffset = 0;
  let iOffset = 0;
  let baseVertex = 0;

  for (let p = 0; p < count; p++) {
    const slot = slots[p];
    const center = p * spacing + stagger;
    const thetaStart = center + halfArc;
    const thetaEnd = center - halfArc;

    for (let s = 0; s <= ARC_SEGMENTS; s++) {
      const t = s / ARC_SEGMENTS;
      const theta = thetaStart + (thetaEnd - thetaStart) * t;
      const x = Math.cos(theta);
      const y = Math.sin(theta);
      const u = slot.u0 + (slot.u1 - slot.u0) * t;

      // Near edge (top of photo)
      vertices[vOffset++] = nearRadius * x;
      vertices[vOffset++] = nearRadius * y;
      vertices[vOffset++] = zNear;
      vertices[vOffset++] = u;
      vertices[vOffset++] = slot.v0;
      vertices[vOffset++] = t;
      vertices[vOffset++] = 0;

      // Far edge (bottom of photo)
      vertices[vOffset++] = farRadius * x;
      vertices[vOffset++] = farRadius * y;
      vertices[vOffset++] = zFar;
      vertices[vOffset++] = u;
      vertices[vOffset++] = slot.v1;
      vertices[vOffset++] = t;
      vertices[vOffset++] = 1;
    }

    for (let s = 0; s < ARC_SEGMENTS; s++) {
      const n0 = baseVertex + s * 2;
      const f0 = n0 + 1;
      const n1 = n0 + 2;
      const f1 = n0 + 3;
      indices[iOffset++] = n0;
      indices[iOffset++] = f0;
      indices[iOffset++] = n1;
      indices[iOffset++] = n1;
      indices[iOffset++] = f0;
      indices[iOffset++] = f1;
    }
    baseVertex += (ARC_SEGMENTS + 1) * 2;
  }

  return { vertices, indices, indexCount: indices.length };
}

export function createTunnel3D(canvas, onContextLost) {
  const atlasCanvas = document.createElement('canvas');
  const atlasCtx = atlasCanvas.getContext('2d', { alpha: false });
  if (!atlasCtx) return null;

  const gl = canvas.getContext('webgl2', { alpha: false, antialias: true, powerPreference: 'high-performance' })
    || canvas.getContext('webgl', { alpha: false, antialias: true, powerPreference: 'high-performance' });
  if (!gl) return null;
  // Software WebGL can stall the main thread during large texture uploads.
  // The canvas renderer remains available on these devices.
  const rendererInfo = gl.getExtension('WEBGL_debug_renderer_info');
  const device = rendererInfo && String(gl.getParameter(rendererInfo.UNMASKED_RENDERER_WEBGL));
  if (isSoftwareRenderer(device)) {
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return null;
  }

  const tileProg = createProgram(gl, TILE_VERT_SRC, TILE_FRAG_SRC);
  const shellProg = createProgram(gl, SHELL_VERT_SRC, SHELL_FRAG_SRC);
  const glowProg = createProgram(gl, GLOW_VERT_SRC, GLOW_FRAG_SRC);
  if (!tileProg || !shellProg || !glowProg) {
    if (tileProg) gl.deleteProgram(tileProg);
    if (shellProg) gl.deleteProgram(shellProg);
    if (glowProg) gl.deleteProgram(glowProg);
    return null;
  }

  const maxTexSize = gl.getParameter(gl.MAX_TEXTURE_SIZE) || 1024;
  const anisoExt = gl.getExtension('EXT_texture_filter_anisotropic')
    || gl.getExtension('WEBKIT_EXT_texture_filter_anisotropic')
    || gl.getExtension('MOZ_EXT_texture_filter_anisotropic');
  const maxAniso = anisoExt ? Math.min(4, gl.getParameter(anisoExt.MAX_TEXTURE_MAX_ANISOTROPY_EXT) || 1) : 1;

  const tileLoc = {
    aPos: gl.getAttribLocation(tileProg, 'aPos'),
    aUv: gl.getAttribLocation(tileProg, 'aUv'),
    aTileUv: gl.getAttribLocation(tileProg, 'aTileUv'),
    uProj: gl.getUniformLocation(tileProg, 'uProj'),
    uView: gl.getUniformLocation(tileProg, 'uView'),
    uAtlas: gl.getUniformLocation(tileProg, 'uAtlas'),
    uReveal: gl.getUniformLocation(tileProg, 'uReveal'),
  };
  const shellLoc = {
    aPos: gl.getAttribLocation(shellProg, 'aPos'),
    uProj: gl.getUniformLocation(shellProg, 'uProj'),
    uView: gl.getUniformLocation(shellProg, 'uView'),
    uRingStep: gl.getUniformLocation(shellProg, 'uRingStep'),
    uReveal: gl.getUniformLocation(shellProg, 'uReveal'),
  };
  const glowLoc = {
    aPos: gl.getAttribLocation(glowProg, 'aPos'),
    uAspect: gl.getUniformLocation(glowProg, 'uAspect'),
    uRadius: gl.getUniformLocation(glowProg, 'uRadius'),
    uAlpha: gl.getUniformLocation(glowProg, 'uAlpha'),
    uCenter: gl.getUniformLocation(glowProg, 'uCenter'),
  };

  const shellMesh = buildShellGeometry();
  const shellVbo = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, shellVbo);
  gl.bufferData(gl.ARRAY_BUFFER, shellMesh.vertices, gl.STATIC_DRAW);
  const shellIbo = gl.createBuffer();
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, shellIbo);
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, shellMesh.indices, gl.STATIC_DRAW);

  const glowVbo = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, glowVbo);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);

  const projMatrix = new Float32Array(16);
  const viewMatrix = new Float32Array(16);

  let viewportWidth = 1;
  let viewportHeight = 1;
  let totalIntroRings = 0;
  let contextLost = false;
  let batches = [];

  function handleLost(event) {
    event.preventDefault();
    contextLost = true;
    onContextLost?.();
  }
  canvas.addEventListener('webglcontextlost', handleLost);

  function configureTexture(texture) {
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    if (anisoExt && maxAniso > 1) {
      gl.texParameterf(gl.TEXTURE_2D, anisoExt.TEXTURE_MAX_ANISOTROPY_EXT, maxAniso);
    }
  }

  function paintAtlas(photos, cols, rows, cellSize, aspects) {
    const texW = cols * cellSize;
    const texH = rows * cellSize;
    if (atlasCanvas.width !== texW || atlasCanvas.height !== texH) {
      atlasCanvas.width = texW;
      atlasCanvas.height = texH;
    }
    atlasCtx.fillStyle = '#0b0e17';
    atlasCtx.fillRect(0, 0, texW, texH);

    const pad = Math.max(2, Math.round(cellSize * 0.016));
    const inner = cellSize - pad * 2;
    const slots = [];
    for (let i = 0; i < photos.length; i++) {
      const col = i % cols;
      const row = Math.floor(i / cols);
      const dx = col * cellSize + pad;
      const dy = row * cellSize + pad;
      drawCoverCell(atlasCtx, photos[i].img, dx, dy, inner, inner, aspects[i]);
      slots.push({
        u0: (dx + 0.5) / texW,
        u1: (dx + inner - 0.5) / texW,
        v0: (dy + 0.5) / texH,
        v1: (dy + inner - 0.5) / texH,
      });
    }
    return slots;
  }

  function uploadBatch(mesh) {
    const texture = gl.createTexture();
    const vbo = gl.createBuffer();
    const ibo = gl.createBuffer();

    configureTexture(texture);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    try {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, atlasCanvas);
    } catch {
      gl.deleteTexture(texture);
      gl.deleteBuffer(vbo);
      gl.deleteBuffer(ibo);
      return null;
    }
    gl.generateMipmap(gl.TEXTURE_2D);

    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, mesh.vertices, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, mesh.indices, gl.STATIC_DRAW);

    return { texture, vbo, ibo, indexCount: mesh.indexCount };
  }

  function disposeBatches() {
    for (const batch of batches) {
      gl.deleteTexture(batch.texture);
      gl.deleteBuffer(batch.vbo);
      gl.deleteBuffer(batch.ibo);
    }
    batches = [];
    totalIntroRings = 0;
    atlasCanvas.width = 0;
    atlasCanvas.height = 0;
  }

  async function beginIntro(photos, isCurrent = () => true) {
    disposeBatches();
    if (!photos.length || contextLost || !isCurrent()) return false;
    const capped = photos;
    const ringSizes = distributeRings(capped.length);
    totalIntroRings = ringSizes.length;

    const aspects = [];
    for (const [ring, count] of ringSizes.entries()) {
      const radius = (wallRadius(ring, ringSizes.length) + wallRadius(ring + 1, ringSizes.length)) / 2;
      const tileAspect = ((TAU / count) * radius * ANGULAR_FILL) / TILE_DEPTH;
      for (let i = 0; i < count; i++) aspects.push(tileAspect);
    }

    const useLargeAtlas = maxTexSize >= 2048 && capped.length > 16;
    if (useLargeAtlas) {
      // Keep near and far photos sharp without allocating a single very tall
      // texture. Smaller atlases reduce peak GPU memory and upload size.
      let ring = 0, offset = 0;
      while (ring < ringSizes.length) {
        const firstRing = ring, firstPhoto = offset;
        let count = 0;
        while (ring < ringSizes.length && (count === 0 || count + ringSizes[ring] <= 32)) {
          count += ringSizes[ring++];
        }
        const cols = 8;
        const rows = 2 ** Math.ceil(Math.log2(Math.ceil(count / cols)));
        const slots = paintAtlas(capped.slice(firstPhoto, firstPhoto + count), cols, rows, 256,
          aspects.slice(firstPhoto, firstPhoto + count));
        const allVertices = [], allIndices = [];
        let vertexBase = 0, slotOffset = 0;
        for (let r = firstRing; r < ring; r++) {
          const size = ringSizes[r];
          const mesh = buildRingMesh(r, size, slots.slice(slotOffset, slotOffset + size), ringSizes.length);
          for (let i = 0; i < mesh.vertices.length; i++) allVertices.push(mesh.vertices[i]);
          for (let i = 0; i < mesh.indices.length; i++) allIndices.push(mesh.indices[i] + vertexBase);
          vertexBase += mesh.vertices.length / FLOATS_PER_VERTEX;
          slotOffset += size;
        }
        const batch = uploadBatch({ vertices: new Float32Array(allVertices), indices: new Uint16Array(allIndices),
          indexCount: allIndices.length });
        if (!batch) { disposeBatches(); return false; }
        batches.push(batch);
        offset += count;
        // Give input, painting and the Skip control a turn between GPU uploads.
        if (ring < ringSizes.length) {
          await new Promise((resolve) => setTimeout(resolve, 0));
          if (!isCurrent()) return false;
        }
      }
      atlasCanvas.width = 0;
      atlasCanvas.height = 0;
      return true;
    }

    const cellSize = maxTexSize >= 1024 ? 256 : 128;
    let offset = 0;
    for (let r = 0; r < ringSizes.length; r++) {
      const count = ringSizes[r];
      const slice = capped.slice(offset, offset + count);
      const sliceAspects = aspects.slice(offset, offset + count);
      const slots = paintAtlas(slice, 4, 4, cellSize, sliceAspects);
      const batch = uploadBatch(buildRingMesh(r, count, slots, ringSizes.length));
      if (!batch) {
        disposeBatches();
        return false;
      }
      batches.push(batch);
      offset += count;
      await new Promise((resolve) => setTimeout(resolve, 0));
      if (!isCurrent()) return false;
    }
    atlasCanvas.width = 0;
    atlasCanvas.height = 0;
    return true;
  }

  function resize(width, height) {
    viewportWidth = Math.max(1, width);
    viewportHeight = Math.max(1, height);
    gl.viewport(0, 0, viewportWidth, viewportHeight);
  }

  function render({ progress, zoom }) {
    if (contextLost || gl.isContextLost()) {
      if (!contextLost) {
        contextLost = true;
        onContextLost?.();
      }
      return;
    }
    const aspect = viewportWidth / viewportHeight;
    let tanHalfX;
    let tanHalfY;
    if (aspect >= 1) {
      tanHalfY = 0.92;
      tanHalfX = tanHalfY * aspect;
    } else {
      tanHalfX = 0.80;
      tanHalfY = tanHalfX / aspect;
    }
    const opening = aperture(progress);
    setPerspective(projMatrix, tanHalfX / opening, tanHalfY / opening, 0.05, 32.0);

    const rings = Math.max(1, totalIntroRings);
    const tunnelDepth = (rings - 1) * RING_STEP + TILE_DEPTH;
    const startZ = -.08;
    const minVisibleWall = Math.min(tunnelDepth * 0.68, 3.9 * RING_STEP);
    const introEndZ = Math.min(startZ - 0.55, -tunnelDepth + minVisibleWall);
    const remainingAhead = tunnelDepth + introEndZ;
    const keepAtReveal = Math.min(remainingAhead * 0.65, 2.6 * RING_STEP);
    const maxRevealTravel = Math.max(0.25, Math.min(1.55, remainingAhead - keepAtReveal));
    const flight = progress * progress * (3 - 2 * progress);
    const camZ = startZ + (introEndZ - startZ) * flight - zoom * maxRevealTravel;

    setLookAtRoll(viewMatrix, 0, 0, camZ, 0, 0, -tunnelDepth, 0);

    gl.clearColor(0.039, 0.047, 0.075, 1.0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.disable(gl.CULL_FACE);

    // 1. Curved background cylinder shell
    gl.disable(gl.BLEND);
    gl.useProgram(shellProg);
    gl.uniformMatrix4fv(shellLoc.uProj, false, projMatrix);
    gl.uniformMatrix4fv(shellLoc.uView, false, viewMatrix);
    gl.uniform1f(shellLoc.uRingStep, RING_STEP);
    gl.uniform1f(shellLoc.uReveal, zoom);
    gl.bindBuffer(gl.ARRAY_BUFFER, shellVbo);
    gl.enableVertexAttribArray(shellLoc.aPos);
    gl.vertexAttribPointer(shellLoc.aPos, 3, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, shellIbo);
    gl.drawElements(gl.TRIANGLES, shellMesh.indexCount, gl.UNSIGNED_SHORT, 0);
    gl.disableVertexAttribArray(shellLoc.aPos);

    // 2. Curved inward-facing photo wall
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.useProgram(tileProg);
    gl.uniformMatrix4fv(tileLoc.uProj, false, projMatrix);
    gl.uniformMatrix4fv(tileLoc.uView, false, viewMatrix);
    gl.uniform1i(tileLoc.uAtlas, 0);
    gl.uniform1f(tileLoc.uReveal, zoom);
    gl.activeTexture(gl.TEXTURE0);

    const stride = FLOATS_PER_VERTEX * 4;
    gl.enableVertexAttribArray(tileLoc.aPos);
    gl.enableVertexAttribArray(tileLoc.aUv);
    gl.enableVertexAttribArray(tileLoc.aTileUv);
    for (const batch of batches) {
      gl.bindTexture(gl.TEXTURE_2D, batch.texture);
      gl.bindBuffer(gl.ARRAY_BUFFER, batch.vbo);
      gl.vertexAttribPointer(tileLoc.aPos, 3, gl.FLOAT, false, stride, 0);
      gl.vertexAttribPointer(tileLoc.aUv, 2, gl.FLOAT, false, stride, 12);
      gl.vertexAttribPointer(tileLoc.aTileUv, 2, gl.FLOAT, false, stride, 20);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, batch.ibo);
      gl.drawElements(gl.TRIANGLES, batch.indexCount, gl.UNSIGNED_SHORT, 0);
    }
    gl.disableVertexAttribArray(tileLoc.aPos);
    gl.disableVertexAttribArray(tileLoc.aUv);
    gl.disableVertexAttribArray(tileLoc.aTileUv);

    // 3. Tight center glow that blooms into the warm reveal
    gl.disable(gl.DEPTH_TEST);
    gl.useProgram(glowProg);
    const maxGlowRadius = Math.hypot(aspect, 1) * 1.48;
    const baseRadius = 0.005;
    gl.uniform1f(glowLoc.uAspect, aspect);
    gl.uniform1f(glowLoc.uRadius, baseRadius + maxGlowRadius * zoom * 1.35);
    gl.uniform1f(glowLoc.uAlpha, zoom);
    gl.uniform2f(glowLoc.uCenter, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, glowVbo);
    gl.enableVertexAttribArray(glowLoc.aPos);
    gl.vertexAttribPointer(glowLoc.aPos, 2, gl.FLOAT, false, 0, 0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.disableVertexAttribArray(glowLoc.aPos);
  }

  function dispose() {
    disposeBatches();
  }

  function destroy() {
    canvas.removeEventListener('webglcontextlost', handleLost);
    disposeBatches();
    if (!contextLost) {
      gl.deleteBuffer(shellVbo);
      gl.deleteBuffer(shellIbo);
      gl.deleteBuffer(glowVbo);
      gl.deleteProgram(tileProg);
      gl.deleteProgram(shellProg);
      gl.deleteProgram(glowProg);
    }
  }

  return {
    resize,
    beginIntro,
    render,
    dispose,
    destroy,
  };
}
