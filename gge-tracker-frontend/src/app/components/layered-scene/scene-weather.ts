import { Container, CreateJs, DisplayObject } from './scene-libraries';
import { Bounds, Point, boundsOf, inside } from './scene-geometry';
import { TAU } from './scene-motion';
import { glowDot } from './scene-particles';

interface Flake {
  node: DisplayObject;
  x: number;
  y: number;
  fall: number;
  sway: number;
}

interface Firefly {
  node: DisplayObject;
  x: number;
  y: number;
  period: number;
  phase: number;
}

const FLAKES = 60;
const FIREFLIES_PER_AREA = 9;

function dot(createjs: CreateJs, image: HTMLCanvasElement, layer: Container, scale: number): DisplayObject {
  const node = new createjs.Bitmap(image);
  node.regX = node.regY = image.width / 2;
  node.scaleX = node.scaleY = scale;
  node.alpha = 0;
  layer.addChild(node);
  return node;
}

export class WindowSnow {
  private readonly bounds: Bounds;
  private readonly flakes: Flake[];

  constructor(
    createjs: CreateJs,
    layer: Container,
    private readonly pane: Point[],
  ) {
    this.bounds = boundsOf(pane);
    const image = glowDot('rgba(235, 243, 255, 1)');
    this.flakes = Array.from({ length: FLAKES }, () => ({
      node: dot(createjs, image, layer, 0.16 + Math.random() * 0.22),
      x: this.bounds.left + Math.random() * this.bounds.width,
      y: Math.random() * this.bounds.height,
      fall: 22 + Math.random() * 26,
      sway: Math.random() * TAU,
    }));
  }

  public update(seconds: number): void {
    for (const flake of this.flakes) {
      flake.node.x = flake.x + 9 * Math.sin(seconds * 0.7 + flake.sway);
      flake.node.y = this.bounds.top + ((flake.y + flake.fall * seconds) % this.bounds.height);
      flake.node.alpha = inside(this.pane, flake.node.x, flake.node.y) ? 0.9 : 0;
    }
  }
}

export class Fireflies {
  private readonly flies: Firefly[];

  constructor(createjs: CreateJs, layer: Container, areas: Point[][]) {
    const image = glowDot('rgba(214, 255, 120, 1)');
    this.flies = areas.flatMap((area) => {
      const bounds = boundsOf(area);
      return Array.from({ length: FIREFLIES_PER_AREA }, () => ({
        node: dot(createjs, image, layer, 0.6 + Math.random() * 0.4),
        x: bounds.left + Math.random() * bounds.width,
        y: bounds.top + Math.random() * bounds.height,
        period: 4 + Math.random() * 4,
        phase: Math.random() * TAU,
      }));
    });
  }

  public update(seconds: number): void {
    for (const fly of this.flies) {
      fly.node.x = fly.x + 22 * Math.sin(seconds * 0.31 + fly.phase) + 7 * Math.sin(seconds * 1.1 + fly.phase * 2);
      fly.node.y = fly.y + 15 * Math.sin(seconds * 0.43 + fly.phase * 1.6);
      fly.node.alpha = 0.95 * Math.pow(Math.max(0, Math.sin((seconds * TAU) / fly.period + fly.phase)), 2);
    }
  }
}
