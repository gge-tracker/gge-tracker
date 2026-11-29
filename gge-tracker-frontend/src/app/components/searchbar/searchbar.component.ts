import { NgClass } from '@angular/common';
import { Component, input, OnChanges, OnInit, output, SimpleChanges, ChangeDetectionStrategy } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterModule } from '@angular/router';

export type SearchValue = string | number | null | undefined;

/**
 * SearchbarComponent provides a customizable search bar UI element
 */
@Component({
  selector: 'app-search-bar',
  imports: [FormsModule, RouterModule, NgClass],
  standalone: true,
  templateUrl: './searchbar.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrls: ['./searchbar.component.css'],
})
export class SearchbarComponent implements OnInit, OnChanges {
  public attrListInput = input.required<string[]>();
  public inputType = input<string>('text');
  public placeholderInput = input.required<string>();
  public touched = input<boolean>(false);
  public searchInput = input.required<SearchValue>();
  public name = input.required<string>();
  public min = input<number | null | undefined>(null);
  public max = input<number | null | undefined>(null);
  public hasContent = input<boolean>(false);
  public search: SearchValue = '';
  public firstValue: SearchValue = '';
  public searchEmitter = output<string>();

  public ngOnInit(): void {
    this.search = this.searchInput();
    this.firstValue = this.searchInput();
  }

  public ngOnChanges(changes: SimpleChanges): void {
    if (changes['searchInput']) {
      this.search = changes['searchInput'].currentValue;
    }
  }

  public updateSearchValue(value: SearchValue): void {
    this.searchEmitter.emit(String(value ?? ''));
  }
}
