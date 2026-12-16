/**
 * Garment photos in the browser: load a file or a canvas, cut the garment out, and bake the texture that is
 * wrapped around the garment shell (see garment.ts). The pixel work is in imageCutout.ts (tested); this file is
 * the thin canvas layer around it, plus a drawn sample garment to use until a real photo is supplied.
 */
import { bakeSleeves, bodyPanel, readFlatLay, type FlatLay } from './flatLay';
import { createRaster, prepareRaster, type Raster, type RGB } from './imageCutout';

/** Photos are shrunk to this many pixels on the long side before processing: plenty for a texture, fast to cut out. */
const MAX_SIDE = 768;
const TEXTURE_WIDTH = 512;

export interface GarmentPhoto {
  /** Identifies the photo, so baked textures can be cached. */
  id: number;
  /** The cutout, cropped to the garment. */
  canvas: HTMLCanvasElement;
  /** Width of the garment's body just above the hem, in pixels of `canvas`. */
  hemWidthPx: number;
  /** Main colour, 0..1. */
  color: RGB;
  /** The cutout's pixels (the same as `canvas`). */
  raster: Raster;
  /** Where the garment's parts are in the photo (flatLay.ts). */
  lay: FlatLay;
  /** The body panel alone, sleeves and background filled from the body's print (flatLay.ts's bodyPanel). */
  panel: HTMLCanvasElement;
}

let nextId = 1;

function readRaster(source: CanvasImageSource, width: number, height: number): Raster {
  const scale = Math.min(1, MAX_SIDE / Math.max(width, height));
  const w = Math.max(1, Math.round(width * scale));
  const h = Math.max(1, Math.round(height * scale));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(source, 0, 0, w, h);
  const image = ctx.getImageData(0, 0, w, h);
  return { width: w, height: h, data: image.data };
}

function toCanvas(r: Raster): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = r.width;
  canvas.height = r.height;
  const copy = createRaster(r.width, r.height);
  copy.data.set(r.data);
  canvas.getContext('2d')!.putImageData(new ImageData(copy.data as Uint8ClampedArray<ArrayBuffer>, r.width, r.height), 0, 0);
  return canvas;
}

function photoFrom(source: CanvasImageSource, width: number, height: number): GarmentPhoto | null {
  const prepared = prepareRaster(readRaster(source, width, height));
  if (!prepared) return null;
  const lay = readFlatLay(prepared.raster);
  if (!lay) return null;
  return {
    id: nextId++,
    canvas: toCanvas(prepared.raster),
    hemWidthPx: lay.hemHalf * 2,
    color: prepared.color,
    raster: prepared.raster,
    lay,
    panel: toCanvas(bodyPanel(prepared.raster, lay, prepared.color)),
  };
}

export function photoFromCanvas(canvas: HTMLCanvasElement): GarmentPhoto | null {
  return photoFrom(canvas, canvas.width, canvas.height);
}

/** Null when no garment could be found in the image (for example a white garment on a white background). */
export async function photoFromFile(file: File): Promise<GarmentPhoto | null> {
  const bitmap = await createImageBitmap(file);
  try {
    return photoFrom(bitmap, bitmap.width, bitmap.height);
  } finally {
    bitmap.close();
  }
}

export interface TextureFrame {
  /** Width the texture covers, cm (the garment's widest flat width). */
  texWidthCm: number;
  /** Nominal garment length, cm: the base of the neck to the hem. */
  lengthCm: number;
  /** Flat width of the garment at the hem, cm. */
  hemFlatWidthCm: number;
}

const css = (c: RGB): string => `rgb(${Math.round(c[0] * 255)}, ${Math.round(c[1] * 255)}, ${Math.round(c[2] * 255)})`;

/**
 * The texture for one panel, covering texWidthCm x lengthCm with the top row at the base of the neck. The photo
 * is scaled so that the width of its body at the hem equals the garment's flat width at the hem, and so that its
 * height equals the charted length. Where the photo does not reach (the shell is wider than the photo's body, or
 * the neckline) the garment's main colour shows.
 */
export function bakeTexture(photo: GarmentPhoto, frame: TextureFrame): HTMLCanvasElement {
  const pxPerCm = TEXTURE_WIDTH / frame.texWidthCm;
  const height = Math.min(1024, Math.max(64, Math.round(frame.lengthCm * pxPerCm)));
  const canvas = document.createElement('canvas');
  canvas.width = TEXTURE_WIDTH;
  canvas.height = height;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = css(photo.color);
  ctx.fillRect(0, 0, TEXTURE_WIDTH, height);

  // across: the body's width at the hem is the garment's flat width at the hem, centred on the photo's centre line;
  // down: the collar's top is the base of the neck and the hem is the charted length below it (a styled flat lay is
  // not to scale, so the two are scaled apart)
  const { lay } = photo;
  const across = ((frame.hemFlatWidthCm * pxPerCm) / (lay.hemHalf * 2)); // texture px per photo px
  const down = (frame.lengthCm * pxPerCm) / (lay.hemY - lay.topY);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(
    photo.panel,
    TEXTURE_WIDTH / 2 - lay.centerX * across,
    -lay.topY * down,
    photo.canvas.width * across,
    photo.canvas.height * down,
  );
  return canvas;
}

/** The texture wrapped round both sleeves, read from the front and back photos (flatLay.ts's bakeSleeves). */
export function bakeSleeveTexture(front: GarmentPhoto, back: GarmentPhoto): HTMLCanvasElement {
  return toCanvas(bakeSleeves(front, back));
}

// --- sample garments -----------------------------------------------------------------------------------------

export interface SampleStyle {
  color: string;
  accent: string;
  longSleeves: boolean;
}

/**
 * A flat-lay garment drawn on a white background, as a stand-in for a product photo. It goes through the same cutout
 * path as an uploaded photo. The chest has a logo or stripes and the back says BACK, so that front, back and the
 * wrapping around the sides are easy to tell apart in the 3D view; the hem has a band so the hem is easy to see.
 */
export function sampleGarmentCanvas(side: 'front' | 'back', style: SampleStyle): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = 600;
  canvas.height = 740;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, 600, 740);

  const outline = (): void => {
    ctx.strokeStyle = 'rgba(0,0,0,0.28)';
    ctx.lineWidth = 3;
    ctx.stroke();
  };
  ctx.fillStyle = style.color;

  // sleeves, lying out beside the body (the shell's own sleeves ignore this part of the photo)
  const sleeve = (m: 1 | -1): void => {
    const x = (dx: number): number => 300 + m * dx;
    ctx.beginPath();
    ctx.moveTo(x(150), 74);
    if (style.longSleeves) {
      ctx.lineTo(x(250), 130);
      ctx.lineTo(x(262), 560);
      ctx.lineTo(x(200), 566);
      ctx.lineTo(x(150), 210);
    } else {
      ctx.lineTo(x(260), 175);
      ctx.lineTo(x(205), 240);
      ctx.lineTo(x(150), 190);
    }
    ctx.closePath();
    ctx.fill();
    outline();
  };
  sleeve(-1);
  sleeve(1);

  // body: collar top at y = 60, hem at y = 680
  // (no outline here: the body's side edges are the shell's side seams, and a drawn line would show as a stripe there)
  ctx.beginPath();
  ctx.rect(150, 60, 300, 620);
  ctx.fill();

  ctx.fillStyle = style.accent;
  ctx.fillRect(150, 646, 300, 34); // hem band
  if (side === 'front') {
    ctx.beginPath();
    ctx.arc(300, 240, 38, 0, Math.PI * 2); // chest logo
    ctx.fill();
    ctx.fillRect(150, 330, 300, 14); // chest stripes
    ctx.fillRect(150, 366, 300, 14);
  } else {
    ctx.font = '700 64px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('BACK', 300, 300);
    ctx.fillRect(280, 80, 40, 22); // neck label
  }

  // neckline, cut out of the top edge of the body
  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.ellipse(300, 56, 56, side === 'front' ? 74 : 30, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = style.accent;
  ctx.lineWidth = 8;
  ctx.beginPath();
  ctx.ellipse(300, 56, 56, side === 'front' ? 74 : 30, 0, 0, Math.PI);
  ctx.stroke();
  return canvas;
}
