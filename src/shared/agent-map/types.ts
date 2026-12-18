export type AgentNode = {
  id: string
  parent: string | null
  name: string
  agent: string
  model: string
  context?: number
  line: string
  state:
    | 'Working'
    | 'Done'
    | 'Stopped'
    | 'Failed'
    | 'Connection lost'
    | 'Waiting for you'
    | 'Waiting'
    | 'Starting'
    | 'Paused'
    | 'Idle'
  since?: number
  start: number
  end?: number
  steps?: string[]
  kept?: boolean
  closing?: boolean
  background?: number
  retired?: boolean
  archived?: boolean
  question?: boolean
  helper?: string
  pane?: string
  session?: string
  workspace?: string
  remote?: string
}
export type MapCheck = {
  id: string
  text: string
  state: 'open' | 'doing' | 'done'
  assignee?: string
  why?: string
  doneWhen?: string
  progress?: string
  files?: string
  proof?: string
  created?: number
  updated?: number
  completed?: number
  revision: number
}
export type MapArea = { id: string; name: string; manager?: string; checks: MapCheck[] }
export type AgentBoard = { run: string; nodes: AgentNode[]; areas: MapArea[] }
