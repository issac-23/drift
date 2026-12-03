import { FADE_TRANSITION_MS, OPACITY_ACTIVE, OPACITY_IDLE } from '../../shared/config'
import { Ball } from './Ball'
import { useLayout, useShell, useSyncStatus, useTasks } from './hooks'
import { Panel } from './Panel'

export default function App(): React.JSX.Element | null {
  const tasks = useTasks()
  const sync = useSyncStatus()
  const layout = useLayout()
  const shell = useShell()

  if (!layout) return null
  const openCount = tasks.filter((t) => t.status === 'todo' || t.status === 'pending').length

  return (
    <div
      data-testid="shell"
      className="relative h-full w-full"
      style={{
        opacity: shell.faded ? OPACITY_IDLE : OPACITY_ACTIVE,
        transition: `opacity ${FADE_TRANSITION_MS}ms ease-in-out`,
      }}
    >
      {/* The orb comes first in the DOM so Tab goes from it into the panel. */}
      <Ball
        rect={layout.ball}
        count={openCount}
        faded={shell.faded}
        onClick={shell.ballClicked}
        onFocus={shell.ballFocused}
        onDragStart={shell.dragStarted}
        onDragEnd={shell.dragEnded}
      />
      <Panel
        rect={layout.panel}
        side={layout.side}
        open={shell.open}
        faded={shell.faded}
        pinned={shell.pinned}
        tasks={tasks}
        sync={sync}
        onTogglePin={shell.togglePin}
      />
    </div>
  )
}
