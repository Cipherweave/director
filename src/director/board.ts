import { statusText } from './connectors-data'
import { modelLabel, type Board } from './shared'
export function mapBoard(board: Board, now: number) {
  const director = board.nodes[0]
  const visible = {
    ...board,
    areas: board.areas.map((a) => ({
      ...a,
      checks: a.checks.map((c) => {
        const agent = board.nodes.find((n) => n.id === (c.assignee ?? a.manager)) ?? director
        const at = c.completed ?? c.updated ?? c.created ?? 0
        const age = now - at
        return {
          at,
          when: at
            ? new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
            : '',
          filed: c.state === 'done' && age >= 7000,
          filing: c.state === 'done' && age >= 6300 && age < 7000,
          fresh: age < 60000,
          detail: {
            agent: agent?.name,
            meta: [a.name, agent?.name].filter(Boolean).join(' · '),
            what: c.why || c.text,
            done: c.doneWhen || c.text,
            now: [c.progress, c.files, c.proof].filter(Boolean).join(' · ') || agent?.line
          },
          ...c
        }
      })
    })),
    nodes: board.nodes
      .filter((n) => !n.archived)
      .map((n) => ({
        bg: n.background,
        ...n,
        line: statusText(n),
        state: n.closing || n.line === 'Confirming handover' ? 'Working' : n.state,
        agent: n.helper === 'Speed' ? 'local' : n.agent,
        model: modelLabel(n.model)
      }))
  }
  return visible
}
