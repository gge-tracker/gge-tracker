import { Directive, ElementRef, OnChanges, OnDestroy, inject, input } from '@angular/core';

const DURATION_MS = 1000;
const CHANGED_CLASS = 'is-changed';

@Directive({ selector: '[appTweenNumber]', standalone: true })
export class TweenNumberDirective implements OnChanges, OnDestroy {
  public readonly appTweenNumber = input.required<number>();
  public readonly tweenFormat = input.required<(value: number) => string>();

  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private shown: number | null = null;
  private frame = 0;

  public ngOnChanges(): void {
    const target = this.appTweenNumber();
    cancelAnimationFrame(this.frame);
    const from = this.shown;
    if (from === null || from === target || globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      this.show(target);
      return;
    }
    this.flash();
    const startedAt = performance.now();
    const step = (): void => {
      const progress = Math.min(1, (performance.now() - startedAt) / DURATION_MS);
      const eased = 1 - (1 - progress) ** 3;
      this.show(progress < 1 ? Math.round(from + (target - from) * eased) : target);
      if (progress < 1) this.frame = requestAnimationFrame(step);
    };
    this.frame = requestAnimationFrame(step);
  }

  public ngOnDestroy(): void {
    cancelAnimationFrame(this.frame);
  }

  private show(value: number): void {
    this.shown = value;
    this.host.nativeElement.textContent = this.tweenFormat()(value);
  }

  private flash(): void {
    const element = this.host.nativeElement;
    element.classList.remove(CHANGED_CLASS);
    void element.offsetWidth;
    element.classList.add(CHANGED_CLASS);
  }
}
