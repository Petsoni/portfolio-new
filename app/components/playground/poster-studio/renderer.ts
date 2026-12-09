// The poster's WebGL2 renderer.
//
// A fragment shader can't read the pixel it is about to overwrite, and the
// GPU's own blending knows only a handful of modes, so every item (a
// stroke or a shape) takes two passes:
//
// 1. Rasterize: the item's stamps, strip or shape go into a one-channel
//    coverage texture, alone. An item never blends with itself, so a
//    Difference stroke that crosses itself stays solid.
// 2. Composite: a shader reads the poster so far and the coverage, and
//    writes blend(poster, color) wherever the item covers, into a second
//    poster texture; that area is copied back into the first.
//
// Both passes are clipped to the item's box. The items are kept as data
// (see model.ts), so an undo or an edit to any of them just replays them
// onto the paper, and the PNG is the same replay at print size.

import { BLEND_GLSL, blendIndex } from "./blend";
import {
  BRUSHES,
  brushById,
  brushTexture,
  strokeWidth,
  type BrushId,
} from "./brushes";
import {
  FLOATS_PER_VERTEX,
  samplePath,
  strokeGeometry,
  strokePath,
  type Bounds,
  type Geometry,
  type InputPoint,
} from "./geometry";
import {
  formatRatio,
  shapeBounds,
  type Draft,
  type Poster,
} from "./model";
import { SHAPE_GLSL, shapeIndex } from "./shapes";

type StrokeDraft = Extract<Draft, { type: "stroke" }>;

// --- Shaders. --------------------------------------------------------------

// One triangle that covers the whole viewport; no vertex data needed.
const FULLSCREEN_VS = /* glsl */ `#version 300 es
out vec2 vUv;
void main() {
  vec2 corner = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  vUv = corner;
  gl_Position = vec4(corner * 2.0 - 1.0, 0.0, 1.0);
}`;

// The paper, and the image laid over it to cover the poster.
const BASE_FS = /* glsl */ `#version 300 es
precision highp float;
in vec2 vUv;
uniform vec3 uPaper;
uniform sampler2D uImage;
uniform bool uHasImage;
uniform vec4 uCover; // scale xy, offset zw
out vec4 outColor;
void main() {
  vec3 color = uPaper;
  if (uHasImage) {
    vec2 uv = vUv * uCover.xy + uCover.zw;
    // The image's first row is its top; the poster's top is at uv.y = 1.
    vec4 image = texture(uImage, vec2(uv.x, 1.0 - uv.y));
    color = mix(color, image.rgb, image.a);
  }
  outColor = vec4(color, 1.0);
}`;

const COMPOSITE_FS = /* glsl */ `#version 300 es
precision highp float;
uniform sampler2D uBackdrop;
uniform sampler2D uCoverage;
uniform vec3 uColor;
uniform float uOpacity;
uniform int uMode;
out vec4 outColor;
${BLEND_GLSL}
void main() {
  ivec2 texel = ivec2(gl_FragCoord.xy);
  vec3 backdrop = texelFetch(uBackdrop, texel, 0).rgb;
  float coverage = texelFetch(uCoverage, texel, 0).r * uOpacity;
  vec3 blended = clamp(blend(uMode, backdrop, uColor), 0.0, 1.0);
  outColor = vec4(mix(backdrop, blended, coverage), 1.0);
}`;

const COPY_FS = /* glsl */ `#version 300 es
precision highp float;
uniform sampler2D uSource;
out vec4 outColor;
void main() {
  outColor = texelFetch(uSource, ivec2(gl_FragCoord.xy), 0);
}`;

// Poster space to clip space: x 0–1 across; y from the middle, in widths.
// A moved stroke is drawn where it was made, shifted by uOffset.
const TO_CLIP = /* glsl */ `
uniform float uRatio; // the poster's height, in widths
uniform vec2 uOffset;
vec4 toClip(vec2 point) {
  point += uOffset;
  return vec4(point.x * 2.0 - 1.0, -point.y / uRatio * 2.0, 0.0, 1.0);
}`;

const STAMP_VS = /* glsl */ `#version 300 es
layout(location = 0) in vec2 aCorner;
layout(location = 1) in vec4 aStamp; // x, y, size, angle
layout(location = 2) in float aAlpha;
out vec2 vUv;
out float vAlpha;
${TO_CLIP}
void main() {
  float c = cos(aStamp.w);
  float s = sin(aStamp.w);
  vec2 local = aCorner * aStamp.z * 0.5;
  vUv = aCorner * 0.5 + 0.5;
  vAlpha = aAlpha;
  gl_Position = toClip(
    aStamp.xy + vec2(c * local.x - s * local.y, s * local.x + c * local.y)
  );
}`;

const RIBBON_VS = /* glsl */ `#version 300 es
layout(location = 0) in vec2 aPosition;
layout(location = 1) in vec2 aUv;
layout(location = 2) in float aAlpha;
out vec2 vUv;
out float vAlpha;
${TO_CLIP}
void main() {
  vUv = aUv;
  vAlpha = aAlpha;
  gl_Position = toClip(aPosition);
}`;

// Stamps and ribbons write their texture's coverage into the red channel.
const MARK_FS = /* glsl */ `#version 300 es
precision highp float;
in vec2 vUv;
in float vAlpha;
uniform sampler2D uTexture;
out vec4 outColor;
void main() {
  float coverage = texture(uTexture, vUv).a * vAlpha;
  outColor = vec4(coverage, 0.0, 0.0, coverage);
}`;

// A shape: one quad over its box (a little larger, for the filtered edge),
// turned about its centre.
const SHAPE_VS = /* glsl */ `#version 300 es
layout(location = 0) in vec2 aCorner;
uniform vec2 uCenter;
uniform vec2 uHalf;
uniform float uAngle;
uniform float uPad;
out vec2 vLocal;
${TO_CLIP}
void main() {
  vec2 local = aCorner * (uHalf + uPad);
  vLocal = local;
  float c = cos(uAngle);
  float s = sin(uAngle);
  gl_Position = toClip(
    uCenter + vec2(c * local.x - s * local.y, s * local.x + c * local.y)
  );
}`;

// Its coverage from its distance: a one-pixel ramp across the edge, so it
// is smooth at any size.
const SHAPE_FS = /* glsl */ `#version 300 es
precision highp float;
in vec2 vLocal;
uniform int uShape;
uniform vec2 uHalf;
out vec4 outColor;
${SHAPE_GLSL}
void main() {
  float d = shapeDistance(uShape, vLocal, uHalf);
  float coverage = clamp(0.5 - d / max(fwidth(d), 1e-6), 0.0, 1.0);
  outColor = vec4(coverage, 0.0, 0.0, coverage);
}`;

interface Program {
  program: WebGLProgram;
  uniforms: Record<string, WebGLUniformLocation>;
}

function compile(
  gl: WebGL2RenderingContext,
  vertex: string,
  fragment: string,
): Program {
  const program = gl.createProgram()!;
  for (const [type, source] of [
    [gl.VERTEX_SHADER, vertex],
    [gl.FRAGMENT_SHADER, fragment],
  ] as const) {
    const shader = gl.createShader(type)!;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      throw new Error(gl.getShaderInfoLog(shader) ?? "Shader failed");
    }
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    throw new Error(gl.getProgramInfoLog(program) ?? "Program failed");
  }
  const uniforms: Record<string, WebGLUniformLocation> = {};
  const count: number = gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS);
  for (let index = 0; index < count; index++) {
    const { name } = gl.getActiveUniform(program, index)!;
    uniforms[name] = gl.getUniformLocation(program, name)!;
  }
  return { program, uniforms };
}

// --- Render targets. -------------------------------------------------------

interface Target {
  texture: WebGLTexture;
  framebuffer: WebGLFramebuffer;
}

/** The textures one poster is drawn in, all the same size. */
interface Targets {
  width: number;
  height: number;
  /** The poster so far. */
  poster: Target;
  /** Where a composite lands before it is copied back into `poster`. */
  scratch: Target;
  /** One item's coverage. */
  coverage: Target;
}

type Rect = [x: number, y: number, width: number, height: number];

// An item's box grows by this many pixels each way before clipping, so
// filtered edges are never cut.
const RECT_MARGIN = 2;
// A shape's quad reaches this many pixels past its box, for the edge ramp.
const SHAPE_PAD_PX = 2;

// What the PNG's longer side aims for, in pixels: an A4 at about 300 dpi.
const EXPORT_LONG_SIDE = 3508;

// Anisotropic filtering keeps stretched ribbon textures crisp; this much
// is plenty.
const MAX_ANISOTROPY = 8;

// The brush previews: a gentle S across a strip, pressing hardest in the
// middle, as wide as this share of the strip's height.
const PREVIEW_WIDTH = 0.42;
const PREVIEW_SWING = 0.18;
const PREVIEW_INSET = 0.06;
const PREVIEW_POINTS = 24;
const PREVIEW_SEED = 7;

const parseHex = (hex: string): [number, number, number] => [
  parseInt(hex.slice(1, 3), 16) / 255,
  parseInt(hex.slice(3, 5), 16) / 255,
  parseInt(hex.slice(5, 7), 16) / 255,
];

/** What one item lays down: its box, and for a stroke, its geometry. */
interface Mark {
  item: Draft;
  geometry: Geometry | null;
  bounds: Bounds;
}

export class PosterRenderer {
  private readonly gl: WebGL2RenderingContext;
  private readonly programs: Record<
    "base" | "composite" | "copy" | "stamp" | "ribbon" | "shape",
    Program
  >;
  private readonly fullscreenVao: WebGLVertexArrayObject;
  private readonly stampVao: WebGLVertexArrayObject;
  private readonly stampBuffer: WebGLBuffer;
  private readonly ribbonVao: WebGLVertexArrayObject;
  private readonly ribbonBuffer: WebGLBuffer;
  private readonly shapeVao: WebGLVertexArrayObject;
  private readonly brushTextures = new Map<BrushId, WebGLTexture>();
  private readonly imageTextures = new WeakMap<ImageBitmap, WebGLTexture>();
  private readonly geometries = new WeakMap<
    InputPoint[],
    Map<string, Geometry | null>
  >();
  /** The largest texture and viewport side this GPU allows. */
  private readonly maxSize: number;

  private display: Targets | null = null;
  /** What the display's poster texture holds: its base and its items. */
  private shown: Pick<Poster, "format" | "paper" | "image" | "items"> | null =
    null;

  /** A renderer on the canvas, or null where WebGL2 is unavailable. */
  static create(canvas: HTMLCanvasElement): PosterRenderer | null {
    const gl = canvas.getContext("webgl2", {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      premultipliedAlpha: false,
      preserveDrawingBuffer: false,
    });
    return gl ? new PosterRenderer(gl) : null;
  }

  private constructor(gl: WebGL2RenderingContext) {
    this.gl = gl;
    this.programs = {
      base: compile(gl, FULLSCREEN_VS, BASE_FS),
      composite: compile(gl, FULLSCREEN_VS, COMPOSITE_FS),
      copy: compile(gl, FULLSCREEN_VS, COPY_FS),
      stamp: compile(gl, STAMP_VS, MARK_FS),
      ribbon: compile(gl, RIBBON_VS, MARK_FS),
      shape: compile(gl, SHAPE_VS, SHAPE_FS),
    };
    const viewport: Int32Array = gl.getParameter(gl.MAX_VIEWPORT_DIMS);
    this.maxSize = Math.min(
      gl.getParameter(gl.MAX_TEXTURE_SIZE),
      gl.getParameter(gl.MAX_RENDERBUFFER_SIZE),
      viewport[0],
      viewport[1],
    );

    this.fullscreenVao = gl.createVertexArray()!;

    // One quad, corner by corner, for stamps and shapes alike.
    const corners = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, corners);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]),
      gl.STATIC_DRAW,
    );

    // Shapes: the quad alone.
    this.shapeVao = gl.createVertexArray()!;
    gl.bindVertexArray(this.shapeVao);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    // Stamps: the quad, drawn once per stamp with its own instance data.
    const stride = FLOATS_PER_VERTEX * Float32Array.BYTES_PER_ELEMENT;
    this.stampVao = gl.createVertexArray()!;
    gl.bindVertexArray(this.stampVao);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    this.stampBuffer = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.stampBuffer);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, stride, 0);
    gl.vertexAttribDivisor(1, 1);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 1, gl.FLOAT, false, stride, 16);
    gl.vertexAttribDivisor(2, 1);

    // Ribbons: a triangle strip, x y u v alpha per vertex.
    this.ribbonVao = gl.createVertexArray()!;
    gl.bindVertexArray(this.ribbonVao);
    this.ribbonBuffer = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.ribbonBuffer);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, stride, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, stride, 8);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 1, gl.FLOAT, false, stride, 16);
    gl.bindVertexArray(null);

    const anisotropy = gl.getExtension("EXT_texture_filter_anisotropic");
    for (const brush of BRUSHES) {
      const texture = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.RGBA,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        brushTexture(brush),
      );
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(
        gl.TEXTURE_2D,
        gl.TEXTURE_MIN_FILTER,
        gl.LINEAR_MIPMAP_LINEAR,
      );
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(
        gl.TEXTURE_2D,
        gl.TEXTURE_WRAP_S,
        // A tiled ribbon mirrors at each repeat, so its ends always meet.
        brush.kind === "ribbon" && brush.uv === "tile"
          ? gl.MIRRORED_REPEAT
          : gl.CLAMP_TO_EDGE,
      );
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      if (anisotropy) {
        gl.texParameterf(
          gl.TEXTURE_2D,
          anisotropy.TEXTURE_MAX_ANISOTROPY_EXT,
          Math.min(
            MAX_ANISOTROPY,
            gl.getParameter(anisotropy.MAX_TEXTURE_MAX_ANISOTROPY_EXT),
          ),
        );
      }
      this.brushTextures.set(brush.id, texture);
    }
  }

  // --- Targets. ------------------------------------------------------------

  private createTarget(width: number, height: number, format: number): Target {
    const { gl } = this;
    const texture = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texStorage2D(gl.TEXTURE_2D, 1, format, width, height);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const framebuffer = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    gl.framebufferTexture2D(
      gl.FRAMEBUFFER,
      gl.COLOR_ATTACHMENT0,
      gl.TEXTURE_2D,
      texture,
      0,
    );
    return { texture, framebuffer };
  }

  private deleteTarget(target: Target) {
    this.gl.deleteTexture(target.texture);
    this.gl.deleteFramebuffer(target.framebuffer);
  }

  private createTargets(width: number, height: number): Targets {
    const { gl } = this;
    return {
      width,
      height,
      poster: this.createTarget(width, height, gl.RGBA8),
      scratch: this.createTarget(width, height, gl.RGBA8),
      coverage: this.createTarget(width, height, gl.R8),
    };
  }

  private deleteTargets(targets: Targets) {
    this.deleteTarget(targets.poster);
    this.deleteTarget(targets.scratch);
    this.deleteTarget(targets.coverage);
  }

  /** A box in poster space as a pixel rectangle (GL's, from the bottom). */
  private rect(bounds: Bounds, width: number, height: number, ratio: number) {
    const toY = (y: number) => (0.5 - y / ratio) * height;
    const x0 = Math.max(0, Math.floor(bounds.minX * width) - RECT_MARGIN);
    const x1 = Math.min(width, Math.ceil(bounds.maxX * width) + RECT_MARGIN);
    const y0 = Math.max(0, Math.floor(toY(bounds.maxY)) - RECT_MARGIN);
    const y1 = Math.min(height, Math.ceil(toY(bounds.minY)) + RECT_MARGIN);
    return x1 > x0 && y1 > y0 ? ([x0, y0, x1 - x0, y1 - y0] as Rect) : null;
  }

  // --- Passes. -------------------------------------------------------------

  private drawBase(targets: Targets, poster: Poster) {
    const { gl } = this;
    const { program, uniforms } = this.programs.base;
    gl.bindFramebuffer(gl.FRAMEBUFFER, targets.poster.framebuffer);
    gl.viewport(0, 0, targets.width, targets.height);
    gl.disable(gl.SCISSOR_TEST);
    gl.useProgram(program);
    gl.uniform3fv(uniforms.uPaper, parseHex(poster.paper!));
    const bitmap = poster.image?.bitmap;
    gl.uniform1i(uniforms.uHasImage, bitmap ? 1 : 0);
    // The image's unit is bound every time, to nothing when there is no
    // image: left as it was, it may still hold this very poster texture,
    // and WebGL refuses a draw that could read what it writes.
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, bitmap ? this.imageTexture(bitmap) : null);
    gl.uniform1i(uniforms.uImage, 0);
    if (bitmap) {
      // Cover: the image fills the poster, cropped evenly on the long side.
      const posterAspect = targets.width / targets.height;
      const imageAspect = bitmap.width / bitmap.height;
      const [scaleX, scaleY] =
        imageAspect > posterAspect
          ? [posterAspect / imageAspect, 1]
          : [1, imageAspect / posterAspect];
      gl.uniform4f(
        uniforms.uCover,
        scaleX,
        scaleY,
        (1 - scaleX) / 2,
        (1 - scaleY) / 2,
      );
    }
    gl.bindVertexArray(this.fullscreenVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  private imageTexture(bitmap: ImageBitmap): WebGLTexture {
    const { gl } = this;
    let texture = this.imageTextures.get(bitmap);
    if (!texture) {
      texture = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.RGBA,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        bitmap,
      );
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(
        gl.TEXTURE_2D,
        gl.TEXTURE_MIN_FILTER,
        gl.LINEAR_MIPMAP_LINEAR,
      );
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      this.imageTextures.set(bitmap, texture);
    }
    return texture;
  }

  /**
   * A finished stroke's geometry, built once per path and brush setting
   * (moving or recoloring it keeps both).
   */
  private strokeGeometryOf(stroke: StrokeDraft): Geometry | null {
    let byStyle = this.geometries.get(stroke.points);
    if (!byStyle) {
      byStyle = new Map();
      this.geometries.set(stroke.points, byStyle);
    }
    const key = `${stroke.brush}:${stroke.size}:${stroke.seed}`;
    if (!byStyle.has(key)) {
      const brush = brushById(stroke.brush);
      byStyle.set(
        key,
        strokeGeometry(
          strokePath(stroke.points).samples,
          brush,
          strokeWidth(brush, stroke.size),
          stroke.seed,
        ),
      );
    }
    return byStyle.get(key)!;
  }

  /**
   * What an item lays down, or null if it lays down nothing. A stroke still
   * being drawn grows between frames, so its geometry is never cached.
   */
  private markOf(item: Draft, live: boolean, width: number): Mark | null {
    if (item.type === "shape") {
      return {
        item,
        geometry: null,
        bounds: shapeBounds({ ...item, id: 0 }, SHAPE_PAD_PX / width),
      };
    }
    const brush = brushById(item.brush);
    const geometry = live
      ? strokeGeometry(
          samplePath(item.points),
          brush,
          strokeWidth(brush, item.size),
          item.seed,
        )
      : this.strokeGeometryOf(item);
    if (!geometry) return null;
    const { minX, minY, maxX, maxY } = geometry.bounds;
    return {
      item,
      geometry,
      bounds: {
        minX: minX + item.dx,
        minY: minY + item.dy,
        maxX: maxX + item.dx,
        maxY: maxY + item.dy,
      },
    };
  }

  /**
   * Pass 1: an item's coverage, inside `rect` of a coverage texture that is
   * `width` × `height` pixels.
   */
  private rasterize(
    { item, geometry }: Mark,
    coverage: Target,
    [width, height]: [number, number],
    ratio: number,
    rect: Rect,
  ) {
    const { gl } = this;
    gl.bindFramebuffer(gl.FRAMEBUFFER, coverage.framebuffer);
    gl.viewport(0, 0, width, height);
    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(...rect);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND);

    if (item.type === "shape") {
      gl.blendEquation(gl.MAX);
      const { program, uniforms } = this.programs.shape;
      gl.useProgram(program);
      gl.uniform1f(uniforms.uRatio, ratio);
      gl.uniform2f(uniforms.uOffset, 0, 0);
      gl.uniform2f(uniforms.uCenter, item.x, item.y);
      gl.uniform2f(uniforms.uHalf, item.w / 2, item.h / 2);
      gl.uniform1f(uniforms.uAngle, item.angle);
      gl.uniform1f(uniforms.uPad, SHAPE_PAD_PX / width);
      gl.uniform1i(uniforms.uShape, shapeIndex(item.shape));
      gl.bindVertexArray(this.shapeVao);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      gl.disable(gl.BLEND);
      return;
    }

    const brush = brushById(item.brush);
    if (brush.kind === "stamp" && brush.build === "over") {
      // Coverage builds up: c = s + c × (1 − s).
      gl.blendEquation(gl.FUNC_ADD);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_COLOR);
    } else {
      gl.blendEquation(gl.MAX);
    }
    const mark = geometry!;
    const { program, uniforms } =
      mark.kind === "ribbon" ? this.programs.ribbon : this.programs.stamp;
    gl.useProgram(program);
    gl.uniform1f(uniforms.uRatio, ratio);
    gl.uniform2f(uniforms.uOffset, item.dx, item.dy);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.brushTextures.get(brush.id)!);
    gl.uniform1i(uniforms.uTexture, 0);
    if (mark.kind === "ribbon") {
      gl.bindVertexArray(this.ribbonVao);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.ribbonBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, mark.data, gl.STREAM_DRAW);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, mark.count);
    } else {
      gl.bindVertexArray(this.stampVao);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.stampBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, mark.data, gl.STREAM_DRAW);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, mark.count);
    }
    gl.disable(gl.BLEND);
  }

  /**
   * Pass 2: the poster with the coverage blended over it, into `into` (the
   * screen when null), clipped to `rect` if one is given.
   */
  private composite(
    targets: Targets,
    item: Draft,
    into: WebGLFramebuffer | null,
    rect: Rect | null,
  ) {
    const { gl } = this;
    const { program, uniforms } = this.programs.composite;
    gl.bindFramebuffer(gl.FRAMEBUFFER, into);
    gl.viewport(0, 0, targets.width, targets.height);
    if (rect) {
      gl.enable(gl.SCISSOR_TEST);
      gl.scissor(...rect);
    } else {
      gl.disable(gl.SCISSOR_TEST);
    }
    gl.useProgram(program);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, targets.poster.texture);
    gl.uniform1i(uniforms.uBackdrop, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, targets.coverage.texture);
    gl.uniform1i(uniforms.uCoverage, 1);
    gl.uniform3fv(uniforms.uColor, parseHex(item.color));
    gl.uniform1f(uniforms.uOpacity, item.opacity);
    gl.uniform1i(uniforms.uMode, blendIndex(item.mode));
    gl.bindVertexArray(this.fullscreenVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  /** Lays one finished item onto the poster texture. */
  private commit(targets: Targets, item: Draft, ratio: number) {
    const { width, height } = targets;
    const mark = this.markOf(item, false, width);
    const rect = mark && this.rect(mark.bounds, width, height, ratio);
    if (!mark || !rect) return;
    this.rasterize(mark, targets.coverage, [width, height], ratio, rect);
    this.composite(targets, item, targets.scratch.framebuffer, rect);
    // Back into the poster texture, still clipped to the item's box.
    const { gl } = this;
    const [x, y, w, h] = rect;
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, targets.scratch.framebuffer);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, targets.poster.framebuffer);
    gl.blitFramebuffer(x, y, x + w, y + h, x, y, x + w, y + h, gl.COLOR_BUFFER_BIT, gl.NEAREST);
  }

  private replay(targets: Targets, poster: Poster) {
    const ratio = formatRatio(poster.format);
    this.drawBase(targets, poster);
    for (const item of poster.items) this.commit(targets, item, ratio);
  }

  /**
   * Brings the display's poster texture up to date: new items on top of
   * the ones it shows are laid on; anything else replays from the paper.
   */
  private sync(display: Targets, poster: Poster) {
    const shown = this.shown;
    const sameBase =
      shown?.format === poster.format &&
      shown.paper === poster.paper &&
      shown.image === poster.image;
    const onTop =
      sameBase &&
      shown.items.length <= poster.items.length &&
      shown.items.every((item, index) => poster.items[index] === item);
    if (onTop) {
      const ratio = formatRatio(poster.format);
      for (const item of poster.items.slice(shown.items.length)) {
        this.commit(display, item, ratio);
      }
    } else {
      this.replay(display, poster);
    }
    this.shown = {
      format: poster.format,
      paper: poster.paper,
      image: poster.image,
      items: poster.items,
    };
  }

  /** Renders a whole poster off screen and reads it back, top row first. */
  private render(poster: Poster, width: number, height: number) {
    const { gl } = this;
    const targets = this.createTargets(width, height);
    this.replay(targets, poster);
    const pixels = new Uint8Array(width * height * 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, targets.poster.framebuffer);
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    this.deleteTargets(targets);
    return flipRows(pixels, width, height);
  }

  // --- Public. -------------------------------------------------------------

  /**
   * Draws the poster on the canvas, with the item being made (if any)
   * blended live over it. The canvas is the size it should draw at.
   */
  draw(poster: Poster, live: Draft | null) {
    const { gl } = this;
    if (poster.paper === null || gl.isContextLost()) return;
    const { width, height } = gl.canvas;
    if (this.display?.width !== width || this.display.height !== height) {
      if (this.display) this.deleteTargets(this.display);
      this.display = this.createTargets(width, height);
      this.shown = null;
    }
    const display = this.display;
    this.sync(display, poster);

    const ratio = formatRatio(poster.format);
    const mark = live && this.markOf(live, true, width);
    const rect = mark && this.rect(mark.bounds, width, height, ratio);
    if (live && mark && rect) {
      // The composite to the screen reads all of the coverage texture, so
      // clear what the last item left in it first.
      gl.bindFramebuffer(gl.FRAMEBUFFER, display.coverage.framebuffer);
      gl.disable(gl.SCISSOR_TEST);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      this.rasterize(mark, display.coverage, [width, height], ratio, rect);
      this.composite(display, live, null, null);
      return;
    }
    const { program, uniforms } = this.programs.copy;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, width, height);
    gl.disable(gl.SCISSOR_TEST);
    gl.useProgram(program);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, display.poster.texture);
    gl.uniform1i(uniforms.uSource, 0);
    gl.bindVertexArray(this.fullscreenVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  /** The poster replayed at print size, as a PNG. */
  toBlob(poster: Poster): Promise<Blob | null> {
    const ratio = formatRatio(poster.format);
    const longSide = Math.min(EXPORT_LONG_SIDE, this.maxSize);
    const width = Math.round(ratio >= 1 ? longSide / ratio : longSide);
    const height = Math.round(ratio >= 1 ? longSide : longSide * ratio);
    const canvas = toCanvas(this.render(poster, width, height));
    return new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
  }

  /** A small picture of a poster, `width` pixels wide, as a data URL. */
  thumbnail(poster: Poster, width: number): string {
    const height = Math.round(width * formatRatio(poster.format));
    return toCanvas(this.render(poster, width, height)).toDataURL("image/png");
  }

  /**
   * A brush's sample stroke as a PNG data URL, white with the stroke in
   * alpha: a CSS mask, so the picker paints it in its own text color.
   */
  previewMask(brushId: BrushId, width: number, height: number): string {
    const { gl } = this;
    const brush = brushById(brushId);
    const ratio = height / width;
    const points: InputPoint[] = Array.from(
      { length: PREVIEW_POINTS },
      (_, index) => {
        const t = index / (PREVIEW_POINTS - 1);
        return {
          x: PREVIEW_INSET + t * (1 - 2 * PREVIEW_INSET),
          y: -Math.sin(t * Math.PI * 2) * PREVIEW_SWING * ratio,
          p: 0.3 + 0.7 * Math.sin(t * Math.PI),
        };
      },
    );
    const geometry = strokeGeometry(
      samplePath(points),
      brush,
      PREVIEW_WIDTH * ratio,
      PREVIEW_SEED,
    );
    const coverage = this.createTarget(width, height, gl.R8);
    if (geometry) {
      // Only the brush and the geometry matter here; the ink is unused.
      const item: StrokeDraft = {
        type: "stroke",
        brush: brushId,
        size: 0,
        seed: PREVIEW_SEED,
        points,
        dx: 0,
        dy: 0,
        color: "#ffffff",
        opacity: 1,
        mode: "normal",
      };
      this.rasterize(
        { item, geometry, bounds: geometry.bounds },
        coverage,
        [width, height],
        ratio,
        [0, 0, width, height],
      );
    }
    const pixels = new Uint8Array(width * height * 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, coverage.framebuffer);
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    this.deleteTarget(coverage);

    // Coverage (red) becomes alpha on white.
    for (let index = 0; index < pixels.length; index += 4) {
      pixels[index + 3] = pixels[index];
      pixels[index] = pixels[index + 1] = pixels[index + 2] = 255;
    }
    return toCanvas(flipRows(pixels, width, height)).toDataURL("image/png");
  }

  /**
   * Frees the GPU's memory now, rather than whenever the page goes. Only
   * once the canvas has left the page: a context can't come back from
   * being lost, and React's development remount keeps the same canvas.
   */
  dispose(): boolean {
    const canvas = this.gl.canvas as HTMLCanvasElement;
    if (canvas.isConnected) return false;
    this.gl.getExtension("WEBGL_lose_context")?.loseContext();
    return true;
  }
}

/** GL reads rows from the bottom up; images run from the top down. */
function flipRows(pixels: Uint8Array, width: number, height: number) {
  const image = new ImageData(width, height);
  const row = width * 4;
  for (let y = 0; y < height; y++) {
    image.data.set(
      pixels.subarray((height - 1 - y) * row, (height - y) * row),
      y * row,
    );
  }
  return image;
}

function toCanvas(image: ImageData) {
  const canvas = document.createElement("canvas");
  canvas.width = image.width;
  canvas.height = image.height;
  canvas.getContext("2d")!.putImageData(image, 0, 0);
  return canvas;
}
