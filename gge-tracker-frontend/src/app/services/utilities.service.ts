import { inject, Injectable } from '@angular/core';
import { BehaviorSubject } from 'rxjs';

import { ApiRestService } from './api-rest.service';
import { ToastService } from './toast.service';
import { ApiLastUpdates, ErrorType } from '@ggetracker-interfaces/empire-ranking';
import { FormatNumberPipe } from '@ggetracker-pipes/format-number.pipe';
import type { Cell, Image, SheetData } from 'write-excel-file/browser';

@Injectable({
  providedIn: 'root',
})
export class UtilitiesService {
  private static readonly SHEET_IMAGE_HEIGHT = 20;
  public dataSubject = new BehaviorSubject<ApiLastUpdates | null>(null);
  public data$ = this.dataSubject.asObservable();
  private readonly apiRestService = inject(ApiRestService);
  private readonly toastService = inject(ToastService);

  constructor() {
    this.loadLastUpdates();
  }

  public scrollToPageTop(): void {
    window.scrollTo({ top: 0, behavior: 'instant' });
  }

  public toLocalDayKey(date: Date): string {
    const month = (date.getMonth() + 1).toString().padStart(2, '0');
    const day = date.getDate().toString().padStart(2, '0');
    return `${date.getFullYear()}-${month}-${day}`;
  }

  public escapeCsv(value: string | null | undefined): string {
    if (value == null) return '';
    return `"${value.replaceAll('"', '""')}"`;
  }

  public constructPlayerLevel(level: number, legendaryLevel: number): string {
    if (legendaryLevel >= 70) {
      return `${level}/${legendaryLevel}`;
    }
    return level.toString();
  }

  public parseValue(value: string | number): number {
    if (typeof value === 'number') return value;
    if (!value) return 0;
    let string_ = value.replaceAll(/\s+/g, '').replaceAll(',', '').toUpperCase();
    let multiplier = 1;
    if (string_.endsWith('B')) {
      multiplier = 1_000_000_000;
      string_ = string_.slice(0, -1);
    } else if (string_.endsWith('M')) {
      multiplier = 1_000_000;
      string_ = string_.slice(0, -1);
    } else if (string_.endsWith('K')) {
      multiplier = 1000;
      string_ = string_.slice(0, -1);
    }
    const numeric = Number(string_);
    if (Number.isNaN(numeric)) return 0;
    return numeric * multiplier;
  }

  public formatNumber(formatNumberPipe: FormatNumberPipe, value: number): string {
    return formatNumberPipe.transform(value);
  }

  public generateOuterRealmsEventFromDate(date: string): Date {
    const d = new Date(date);
    // Event always begin 4 days before the collection date
    d.setDate(d.getDate() - 4);
    return d;
  }

  public async exportDataXlsx(
    worksheetName: string,
    headers: string[],
    dataRows: any[][],
    fileName: string,
  ): Promise<void> {
    const { default: writeExcelFile } = await import('write-excel-file/browser');
    const images: Image[] = [];
    const imageLoads = new Map<string, Promise<Omit<Image, 'anchor'>>>();
    const rows = await Promise.all(
      dataRows.map((dataRow, rowIndex) =>
        Promise.all(
          dataRow.map(async (value, columnIndex): Promise<Cell> => {
            if (typeof value === 'number') return Number.isFinite(value) ? value : null;
            if (typeof value !== 'string' || !value.startsWith('url=')) return value ?? null;
            const imageUrl = value.slice(4);
            if (!imageLoads.has(imageUrl)) imageLoads.set(imageUrl, this.loadSheetImage(imageUrl));
            images.push({
              ...(await imageLoads.get(imageUrl)!),
              anchor: { row: rowIndex + 2, column: columnIndex + 1 },
            });
            return imageUrl.split('/').at(-1)?.split('.')[0] ?? '';
          }),
        ),
      ),
    );
    const sheetData: SheetData = [headers.map((header) => ({ value: header, fontWeight: 'bold' })), ...rows];
    const columns = headers.map((header, columnIndex) => ({
      width: Math.max(10, header.length, ...rows.map((row) => String(row[columnIndex] ?? '').length)) + 2,
    }));
    await writeExcelFile(sheetData, { sheet: worksheetName, columns, images }).toFile(fileName);
  }

  public calculateWoaEventEndTime(collectDate: Date): Date {
    const hours = collectDate.getUTCHours();
    collectDate.setUTCMinutes(0, 0, 0);
    collectDate.setUTCHours(hours + 1);
    return collectDate;
  }

  public calculateWoaEventBeginTime(collectDate: Date): Date {
    const calculateEventEndTime = this.calculateWoaEventEndTime(collectDate);
    calculateEventEndTime.setUTCHours(calculateEventEndTime.getUTCHours() - 12);
    return calculateEventEndTime;
  }

  public async loadImageAsBase64(url: string): Promise<string> {
    const response = await fetch(url);
    const blob = await response.blob();
    return new Promise((resolve) => {
      const reader = new FileReader();
      reader.addEventListener('load', () => resolve(reader.result as string));
      reader.readAsDataURL(blob);
    });
  }

  public loadLastUpdates(): void {
    void this.apiRestService.getLastUpdates(true).then((response) => {
      try {
        if (!response.success) throw new Error('Error fetching last updates');
        const lastUpdate = response.data;
        this.dataSubject.next(lastUpdate);
      } catch {
        this.toastService.add(ErrorType.ERROR_OCCURRED, 5000);
      }
    });
  }

  private async loadSheetImage(url: string): Promise<Omit<Image, 'anchor'>> {
    const response = await fetch(url);
    const content = await response.blob();
    const bitmap = await createImageBitmap(content);
    const scale = Math.min(1, UtilitiesService.SHEET_IMAGE_HEIGHT / bitmap.height);
    const size = { width: Math.round(bitmap.width * scale), height: Math.round(bitmap.height * scale) };
    bitmap.close();
    return { content, contentType: content.type || 'image/png', dpi: 96, ...size };
  }
}
