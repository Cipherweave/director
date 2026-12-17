import {useState} from 'react'
import {Button} from '@/components/ui/button'
import {Textarea} from '@/components/ui/textarea'
import {AgentLaunchPicker} from '@/components/agent/AgentLaunchPicker'
import {useNewTabAgentMenuRows} from '@/components/agent/launch-menu/use-new-tab-agent-menu-rows'
import {useAgentDetectionTargetForWorktree} from '@/lib/agent-session/launch/inventory/useAgentDetectionTarget'
import type {AgentPickerDraft} from '../../../../shared/agent-launch/picker/agent-launch-picker'
import type {TuiAgent} from '../../../../shared/agent-launch/catalog/tui-agent'

export default function Director({workspace,start,busy}:{workspace:string;start:(agent:TuiAgent,model:string|undefined,goal:string)=>void;busy:boolean}){
 const [goal,setGoal]=useState('')
 const [choice,choose]=useState<{agent:TuiAgent;draft?:AgentPickerDraft}>()
 const detection=useAgentDetectionTargetForWorktree(workspace)
 const model=useNewTabAgentMenuRows(workspace,true,detection)
 return <form className="m-auto flex w-full max-w-sm flex-col gap-3 p-4 text-sm" onSubmit={e=>{e.preventDefault();if(choice&&goal.trim()&&!busy)start(choice.agent,choice.draft?.choices.model??undefined,goal.trim())}}>
 <strong>Start a Director</strong>
 <span>Model</span>
 <AgentLaunchPicker model={model} worktreeId={workspace} value={choice?.draft} agent={choice?.agent??null} emptyLabel="Choose model" disabled={busy} onPick={(agent,draft)=>choose({agent,draft})}/>
 <label>Goal<Textarea className="mt-1" disabled={busy} value={goal} onChange={e=>setGoal(e.target.value)} maxLength={8000} required/></label>
 <Button disabled={busy||!choice||!goal.trim()} type="submit">{busy?'Starting…':'Start'}</Button>
 </form>
}
