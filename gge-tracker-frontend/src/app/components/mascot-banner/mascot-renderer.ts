export interface MascotPose {
  time: number;
  gust: number;
  lookX: number;
  lookY: number;
  roll: number;
  breath: number;
  eyesShut: number;
  winkShut: number;
}

const TEXTURES = ['bust', 'blink', 'rig'] as const;
type TextureName = (typeof TEXTURES)[number];

const TEXTURE_FILES: Record<TextureName, string> = {
  bust: '/assets/mascot/bust.webp',
  blink: '/assets/mascot/blink.webp',
  rig: '/assets/mascot/rig.png',
};

const VERTEX_SHADER = `
attribute vec2 position;
varying vec2 uv;
void main() {
  uv = vec2(position.x * 0.5 + 0.5, 0.5 - position.y * 0.5);
  gl_Position = vec4(position, 0.0, 1.0);
}`;

const FRAGMENT_SHADER = `
precision mediump float;
uniform sampler2D bust;
uniform sampler2D blink;
uniform sampler2D rig;
uniform float time;
uniform float gust;
uniform vec2 look;
uniform float roll;
uniform float breath;
uniform float eyesShut;
uniform float winkShut;
varying vec2 uv;

const vec2 NECK = vec2(0.53, 0.72);

vec2 headOffset(vec2 p, float head) {
  vec2 relative = p - NECK;
  float angle = roll * head;
  vec2 rolled = vec2(cos(angle) * relative.x - sin(angle) * relative.y, sin(angle) * relative.x + cos(angle) * relative.y);
  return (rolled + NECK - p) + (look + vec2(0.0, breath)) * head;
}

vec2 windOffset(vec2 p, float wind) {
  float phase = time * 1.9 + p.x * 6.0 - p.y * 4.0;
  vec2 ripple = vec2(sin(phase) + 0.5 * sin(phase * 2.3 + p.y * 13.0), 0.45 * sin(phase * 1.6 + p.x * 10.0));
  vec2 streaming = vec2(-0.55, -0.12) * gust;
  return wind * (ripple * (0.006 + 0.012 * gust) + streaming * 0.022);
}

vec4 over(vec4 top, float amount, vec4 bottom) {
  return top * amount + bottom * (1.0 - top.a * amount);
}

void main() {
  vec2 weights = texture2D(rig, uv).rg;
  vec2 source = uv - headOffset(uv, weights.g) - windOffset(uv, weights.r);
  if (source.x < 0.0 || source.x > 1.0 || source.y < 0.0 || source.y > 1.0) {
    gl_FragColor = vec4(0.0);
    return;
  }
  vec4 color = texture2D(bust, source);
  float shut = max(eyesShut, winkShut * step(source.x, 0.625));
  color = over(texture2D(blink, source), shut, color);
  gl_FragColor = color;
}`;

export class MascotRenderer {
  private readonly gl: WebGLRenderingContext;
  private readonly program: WebGLProgram;
  private readonly uniforms = new Map<string, WebGLUniformLocation | null>();

  private constructor(gl: WebGLRenderingContext, program: WebGLProgram) {
    this.gl = gl;
    this.program = program;
  }

  public static async create(canvas: HTMLCanvasElement): Promise<MascotRenderer | undefined> {
    const gl = canvas.getContext('webgl', { premultipliedAlpha: true, alpha: true, antialias: false });
    if (!gl) return undefined;
    const program = compileProgram(gl);
    if (!program) return undefined;
    const renderer = new MascotRenderer(gl, program);
    const images = await Promise.all(TEXTURES.map((name) => loadImage(TEXTURE_FILES[name])));
    renderer.setUp(images);
    return renderer;
  }

  public draw(pose: MascotPose): void {
    const gl = this.gl;
    const canvas = gl.canvas as HTMLCanvasElement;
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.uniform1f(this.uniform('time'), pose.time);
    gl.uniform1f(this.uniform('gust'), pose.gust);
    gl.uniform2f(this.uniform('look'), pose.lookX, pose.lookY);
    gl.uniform1f(this.uniform('roll'), pose.roll);
    gl.uniform1f(this.uniform('breath'), pose.breath);
    gl.uniform1f(this.uniform('eyesShut'), pose.eyesShut);
    gl.uniform1f(this.uniform('winkShut'), pose.winkShut);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  private setUp(images: HTMLImageElement[]): void {
    const gl = this.gl;
    gl.useProgram(this.program);
    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const position = gl.getAttribLocation(this.program, 'position');
    gl.enableVertexAttribArray(position);
    gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    for (const [unit, name] of TEXTURES.entries()) {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, images[unit]);
      gl.uniform1i(this.uniform(name), unit);
    }
  }

  private uniform(name: string): WebGLUniformLocation | null {
    if (!this.uniforms.has(name)) this.uniforms.set(name, this.gl.getUniformLocation(this.program, name));
    return this.uniforms.get(name) ?? null;
  }
}

function compileProgram(gl: WebGLRenderingContext): WebGLProgram | undefined {
  const program = gl.createProgram();
  for (const [type, source] of [
    [gl.VERTEX_SHADER, VERTEX_SHADER],
    [gl.FRAGMENT_SHADER, FRAGMENT_SHADER],
  ] as const) {
    const shader = gl.createShader(type);
    if (!shader) return undefined;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      console.warn('Mascot shader failed', gl.getShaderInfoLog(shader));
      return undefined;
    }
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  return gl.getProgramParameter(program, gl.LINK_STATUS) ? program : undefined;
}

function loadImage(source: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.decoding = 'async';
    image.addEventListener('load', (): void => resolve(image));
    image.addEventListener('error', (): void => reject(new Error(`Mascot texture failed: ${source}`)));
    image.src = source;
  });
}
