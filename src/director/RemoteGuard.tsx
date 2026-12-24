import { Component, type ReactNode } from 'react'
import { command, report } from './client'
import type { View } from './shared'

type Props = { view: View; children: ReactNode }
type State = { run?: string; error?: Error }
/**
 * What another computer sends may have a form that cannot be drawn. Then its tab is closed and the
 * window stays; a fault in a view of this computer goes on as without this.
 */
export class RemoteGuard extends Component<Props, State> {
  state: State = {}
  static getDerivedStateFromError = (error: Error) => ({ error })
  /** A fault belongs to the tab it came from: the next one starts without it. */
  static getDerivedStateFromProps({ view }: Props, { run }: State) {
    return run === view.board.run ? null : { run: view.board.run, error: undefined }
  }
  componentDidCatch() {
    if (this.props.view.remote) {
      report(
        new Error('The other computer sent something Director cannot show. Its tab was closed.')
      )
      void command({ action: 'closeTab', id: this.props.view.board.run }).catch(report)
    }
  }
  render() {
    const { error } = this.state
    if (error && !this.props.view.remote) {
      throw error
    }
    return error ? null : this.props.children
  }
}
