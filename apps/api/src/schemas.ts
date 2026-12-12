import { z } from 'zod';
import { BASES, CATEGORIES, STRETCHES } from '@fitting-room/fit-engine';

// Body girths (cm). Tighter than the engine's own bounds: this is the public contract.
const bodyGirth = z.number().min(30).max(250);

export const bodySchema = z.strictObject({
  chest: bodyGirth.optional(),
  waist: bodyGirth.optional(),
  hip: bodyGirth.optional(),
  thigh: bodyGirth.optional(),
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
});

export const chartSchema = z.strictObject({
  category: z.enum(CATEGORIES),
  stretch: z.enum(STRETCHES),
  basis: z.enum(BASES).optional(),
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
    /** Measured/slider body girths. Overrides any estimated value for the same zone. */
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
