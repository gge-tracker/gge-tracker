import { Component, Input, ChangeDetectionStrategy } from '@angular/core';

import { LucideDynamicIcon } from '@lucide/angular';
import {
  LucideArrowDown01,
  LucideArrowUpRight,
  LucideBell,
  LucideChevronDown,
  LucideClock,
  LucideGlobe,
  LucideInfo,
  LucideMenu,
  LucideSearch,
  LucideTrendingDown,
  LucideTriangleExclamationPoint,
  LucideTrophy,
  LucideX,
  LucideZap,
} from './lucide-icons';

export const myIcons = {
  ChevronDown: LucideChevronDown,
  Menu: LucideMenu,
  Search: LucideSearch,
  Info: LucideInfo,
  Globe: LucideGlobe,
  ArrowDown01: LucideArrowDown01,
  Clock: LucideClock,
  TrendingDown: LucideTrendingDown,
  Trophy: LucideTrophy,
  Zap: LucideZap,
  TriangleAlert: LucideTriangleExclamationPoint,
  ArrowUpRight: LucideArrowUpRight,
  Bell: LucideBell,
  X: LucideX,
};

/**
 * Icon component to display lucide icons
 * Usage: <app-icon name="Search" size="32"></app-icon>
 */
@Component({
  selector: 'app-icon',
  imports: [LucideDynamicIcon],
  template: `<span class="lucide d-flex"><svg [lucideIcon]="icons[name]" [size]="size"></svg></span>`,
  changeDetection: ChangeDetectionStrategy.Eager,
  standalone: true,
})
export class IconComponent {
  @Input() public name: keyof typeof myIcons = 'Info';
  @Input() public size: number = 24;

  protected readonly icons = myIcons;
}
