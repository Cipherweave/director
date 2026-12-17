import * as z from 'zod'
import { roleFits } from './roles'
const id = z.string().trim().min(1).max(160)
const line = z
  .string()
  .trim()
  .min(1)
  .max(240)
  .refine((v) => !/[\r\n]/.test(v))
export const MapStartParams = z.strictObject({
  session: id,
  workspace: z.string().min(1).max(8192),
  goal: z.string().trim().min(1).max(8000),
  agent: id,
  model: id,
  managerPrompt: z.string().refine(roleFits).optional()
})
export const MapReadParams = z.strictObject({ run: id })
const note = z.string().trim().min(1).max(8000)
export const ChecklistParams = z.strictObject({
  run: id.optional(),
  callerTerminalHandle: z.string().optional(),
  change: z.discriminatedUnion('action', [
    z.strictObject({ action: z.literal('list') }),
    z.strictObject({
      action: z.literal('add'),
      area: line,
      text: line,
      assign: id.optional(),
      why: note,
      doneWhen: note,
      progress: note.optional(),
      files: note.optional()
    }),
    z.strictObject({
      action: z.literal('set'),
      id,
      revision: z.number().int().nonnegative(),
      progress: note.optional(),
      files: note.optional(),
      proof: note.optional(),
      state: z.enum(['open', 'doing', 'done'])
    })
  ])
})
export type Change = z.infer<typeof ChecklistParams>['change']
