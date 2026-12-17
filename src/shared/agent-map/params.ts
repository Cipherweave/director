import * as z from 'zod'
const id=z.string().trim().min(1).max(160)
const line=z.string().trim().min(1).max(240).refine(v=>!/[\r\n]/.test(v))
export const MapStartParams=z.strictObject({session:id,workspace:z.string().min(1).max(8192),goal:z.string().trim().min(1).max(8000),agent:id,model:id})
export const MapReadParams=z.strictObject({run:id})
export const ChecklistParams=z.strictObject({
 run:id.optional(),callerTerminalHandle:z.string().optional(),
 change:z.discriminatedUnion('action',[
 z.strictObject({action:z.literal('list')}),
 z.strictObject({action:z.literal('add'),area:line,text:line,assign:id.optional()}),
 z.strictObject({action:z.literal('set'),id,revision:z.number().int().nonnegative(),state:z.enum(['open','doing','done'])})
 ])
})
export type Change=z.infer<typeof ChecklistParams>['change']
