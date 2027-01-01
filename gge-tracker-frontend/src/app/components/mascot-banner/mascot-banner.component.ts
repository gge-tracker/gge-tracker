import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  NgZone,
  ViewChild,
  afterNextRender,
  inject,
} from '@angular/core';
import { MascotPose, MascotRenderer } from './mascot-renderer';

const LOOK_RANGE = { x: 0.014, y: 0.009 };
const ROLL_RANGE = 0.035;
const FOLLOW_RATE = 4;
const GUST_RATE = 1.2;
const BLINK_MS = 130;
const WINK_MS = 420;

@Component({
  selector: 'app-mascot-banner',
  standalone: true,
  templateUrl: './mascot-banner.component.html',
  styleUrl: './mascot-banner.component.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { 'aria-hidden': 'true' },
})
export class MascotBannerComponent {
  @ViewChild('canvas', { static: true }) public canvas!: ElementRef<HTMLCanvasElement>;

  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly zone = inject(NgZone);
  private readonly timers = new Set<ReturnType<typeof setTimeout>>();
  private readonly pointer = { inside: false, x: 0, y: 0, lastX: 0, lastY: 0, lastAt: 0 };
  private readonly look = { x: 0, y: 0 };
  private renderer?: MascotRenderer;
  private visible = true;
  private still = false;
  private frame = 0;
  private lastFrameAt = 0;
  private elapsed = 0;
  private gust = 0.3;
  private gustTarget = 0.3;
  private gustBoost = 0;
  private eyesShut = 0;
  private winkShut = 0;

  constructor() {
    const destroyReference = inject(DestroyRef);
    afterNextRender(() => this.zone.runOutsideAngular(() => void this.start(destroyReference)));
    destroyReference.onDestroy(() => {
      cancelAnimationFrame(this.frame);
      for (const timer of this.timers) clearTimeout(timer);
    });
  }

  private async start(destroyReference: DestroyRef): Promise<void> {
    this.still = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const canvas = this.canvas.nativeElement;
    const ratio = Math.min(globalThis.devicePixelRatio || 1, 3);
    canvas.width = Math.round(canvas.clientWidth * ratio);
    canvas.height = Math.round(canvas.clientHeight * ratio);
    try {
      this.renderer = await MascotRenderer.create(canvas);
    } catch {
      return;
    }
    if (!this.renderer) return;
    canvas.addEventListener('webglcontextlost', () => this.stop());
    this.listen(destroyReference);
    this.host.classList.add('is-live');
    this.scheduleBlink();
    this.scheduleGust();
    this.resume();
  }

  private listen(destroyReference: DestroyRef): void {
    const onMove = (event: PointerEvent): void => this.onMove(event);
    const onLeave = (event: PointerEvent): void => this.onLeave(event);
    this.host.addEventListener('pointermove', onMove);
    this.host.addEventListener('pointerleave', onLeave);
    const observer = new IntersectionObserver(([entry]) => {
      this.visible = entry.isIntersecting;
      if (this.visible) this.resume();
    });
    observer.observe(this.host);
    destroyReference.onDestroy(() => {
      this.host.removeEventListener('pointermove', onMove);
      this.host.removeEventListener('pointerleave', onLeave);
      observer.disconnect();
    });
  }

  private onMove(event: PointerEvent): void {
    if (event.pointerType !== 'mouse') return;
    const box = this.host.getBoundingClientRect();
    const stage = this.canvas.nativeElement.getBoundingClientRect();
    this.pointer.inside = true;
    this.pointer.x = this.clamp((event.clientX - (stage.left + stage.width / 2)) / (box.width / 2));
    this.pointer.y = this.clamp((event.clientY - (stage.top + stage.height * 0.4)) / (box.height / 2));
    const now = performance.now();
    const sinceLast = Math.max(now - this.pointer.lastAt, 8);
    const speed = Math.hypot(event.clientX - this.pointer.lastX, event.clientY - this.pointer.lastY) / sinceLast;
    if (now - this.pointer.lastAt < 100) this.gustBoost = Math.min(1, this.gustBoost + speed * 0.06);
    Object.assign(this.pointer, { lastX: event.clientX, lastY: event.clientY, lastAt: now });
    this.resume();
  }

  private onLeave(event: PointerEvent): void {
    this.pointer.inside = false;
    this.resume();
    if (event.pointerType === 'mouse' && Math.random() < 0.3) this.later(() => this.blink(true), 300);
  }

  private resume(): void {
    if (this.frame || !this.visible || !this.renderer) return;
    this.lastFrameAt = performance.now();
    this.frame = requestAnimationFrame((now) => this.tick(now));
  }

  private stop(): void {
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.renderer = undefined;
    this.host.classList.remove('is-live');
  }

  private tick(now: number): void {
    this.frame = 0;
    if (!this.renderer || !this.visible) return;
    const seconds = Math.min((now - this.lastFrameAt) / 1000, 0.1);
    this.lastFrameAt = now;
    this.advance(seconds);
    this.renderer.draw(this.pose());
    if (this.still) return;
    this.host.style.setProperty('--look-x', this.look.x.toFixed(3));
    this.host.style.setProperty('--look-y', this.look.y.toFixed(3));
    this.frame = requestAnimationFrame((next) => this.tick(next));
  }

  private advance(seconds: number): void {
    this.elapsed += seconds;
    const follow = 1 - Math.exp(-FOLLOW_RATE * seconds);
    const targetX = this.pointer.inside ? this.pointer.x : Math.sin(this.elapsed * 0.23) * 0.35;
    const targetY = this.pointer.inside ? this.pointer.y : Math.sin(this.elapsed * 0.17 + 1) * 0.25;
    this.look.x += (targetX - this.look.x) * follow;
    this.look.y += (targetY - this.look.y) * follow;
    this.gustBoost *= Math.exp(-0.8 * seconds);
    const gustGoal = Math.min(1, this.gustTarget + this.gustBoost);
    this.gust += (gustGoal - this.gust) * (1 - Math.exp(-GUST_RATE * seconds));
  }

  private pose(): MascotPose {
    if (this.still) {
      return {
        time: 0,
        gust: 0,
        lookX: 0,
        lookY: 0,
        roll: 0,
        breath: 0,
        eyesShut: this.eyesShut,
        winkShut: this.winkShut,
      };
    }
    return {
      time: this.elapsed,
      gust: this.gust,
      lookX: this.look.x * LOOK_RANGE.x,
      lookY: this.look.y * LOOK_RANGE.y,
      roll: this.look.x * ROLL_RANGE + Math.sin(this.elapsed * 0.4) * 0.008,
      breath: Math.sin(this.elapsed * 1.1) * 0.0025,
      eyesShut: this.eyesShut,
      winkShut: this.winkShut,
    };
  }

  private scheduleGust(): void {
    this.later(
      () => {
        this.gustTarget = 0.1 + Math.random() ** 2 * 0.8;
        this.scheduleGust();
      },
      2500 + Math.random() * 4500,
    );
  }

  private scheduleBlink(): void {
    this.later(
      () => {
        this.blink(Math.random() < 0.08);
        this.scheduleBlink();
      },
      2600 + Math.random() * 4200,
    );
  }

  private blink(wink: boolean): void {
    if (wink) this.winkShut = 1;
    else this.eyesShut = 1;
    this.resume();
    this.later(
      () => {
        this.eyesShut = 0;
        this.winkShut = 0;
        this.resume();
      },
      wink ? WINK_MS : BLINK_MS,
    );
  }

  private later(task: () => void, delayMs: number): void {
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      task();
    }, delayMs);
    this.timers.add(timer);
  }

  private clamp(value: number): number {
    return Math.max(-1, Math.min(1, value));
  }
}
