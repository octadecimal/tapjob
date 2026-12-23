import { z } from 'zod';

export const HEALTH_STATUSES = ['ok', 'degraded'] as const;
export type HealthStatus = (typeof HEALTH_STATUSES)[number];

export const DATABASE_HEALTH_STATUSES = ['ok', 'error'] as const;
export type DatabaseHealthStatus = (typeof DATABASE_HEALTH_STATUSES)[number];

export const healthResponseSchema = z.object({
  status: z.enum(HEALTH_STATUSES),
  service: z.literal('tapjob-api'),
  database: z.enum(DATABASE_HEALTH_STATUSES),
  schemaVersion: z.number().int().nonnegative(),
  timestamp: z.iso.datetime(),
});

export type HealthResponse = z.infer<typeof healthResponseSchema>;

export function parseHealthResponse(value: unknown): HealthResponse {
  return healthResponseSchema.parse(value);
}
