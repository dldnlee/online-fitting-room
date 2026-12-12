import { z } from 'zod';
import { BASES, CATEGORIES, STRETCHES } from '@fitting-room/fit-engine';

// Body measurements (cm). Tighter than the engine's own bounds: this is the public contract.
const bodyGirth = z.number().min(30).max(250);

export const bodySchema = z.strictObject({
  chest: bodyGirth.optional(),
  waist: bodyGirth.optional(),
  hip: bodyGirth.optional(),
  thigh: bodyGirth.optional(),
  /** Shoulder width, shoulder point to shoulder point. */
  shoulder: z.number().min(25).max(70).optional(),
  /** Arm length, shoulder point to wrist bone. Compared with a chart's `sleeve` (long sleeves only). */
  sleeve: z.number().min(30).max(100).optional(),
  /** Back neck point to natural waist. Compared with a top's `length`. */
  backLength: z.number().min(25).max(75).optional(),
  /** Natural waist to ankle bone. Compared with a bottom's `length`. */
  legLength: z.number().min(50).max(140).optional(),
});

export const estimateSchema = z.strictObject({
  heightCm: z.number().min(100).max(230),
  weightKg: z.number().min(25).max(300),
  sex: z.enum(['female', 'male', 'unspecified']).optional(),
});

const chartValue = z.number().positive().max(300);

export const sizeEntrySchema = z.strictObject({
  label: z.string().trim().min(1).max(20),
  chest: chartValue.optional(),
  waist: chartValue.optional(),
  hip: chartValue.optional(),
  thigh: chartValue.optional(),
  /** Straight lengths, used as listed (not doubled like a flat girth). */
  shoulder: chartValue.optional(),
  sleeve: chartValue.optional(),
  length: chartValue.optional(),
});

export const chartSchema = z.strictObject({
  category: z.enum(CATEGORIES),
  stretch: z.enum(STRETCHES),
  basis: z.enum(BASES).optional(),
  /** `sleeve` is only compared when this is 'long'. */
  sleeveStyle: z.enum(['short', 'long']).optional(),
  /** Girth zones only: shoulder, sleeve and length are never flat-doubled. */
  basisByZone: z
    .strictObject({
      chest: z.enum(BASES).optional(),
      waist: z.enum(BASES).optional(),
      hip: z.enum(BASES).optional(),
      thigh: z.enum(BASES).optional(),
    })
    .optional(),
  sizes: z.array(sizeEntrySchema).min(1).max(30),
});

export const fitRequestSchema = z
  .strictObject({
    /** Measured/slider body measurements. Overrides any estimated value for the same key. */
    body: bodySchema.optional(),
    /** Height/weight; used to estimate any body zone not given in `body`. */
    estimate: estimateSchema.optional(),
    chart: chartSchema,
    locale: z.enum(['ko', 'en']).optional(),
  })
  .refine((v) => v.estimate !== undefined || (v.body !== undefined && Object.keys(v.body).length > 0), {
    message: 'Provide `body` (at least one zone) and/or `estimate` (heightCm + weightKg)',
    path: ['body'],
  });

export type FitRequest = z.infer<typeof fitRequestSchema>;
