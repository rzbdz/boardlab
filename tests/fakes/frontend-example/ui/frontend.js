// An example version 2 frontend: plain JavaScript, no build step. React and boardlab/ui come from the page.
import { createElement as h, forwardRef, useState } from 'react'
import { builtin, Button, defineFrontend, HistoryPage, ShellStatus, TopBar, useShell } from 'boardlab/ui'

const BuiltinButton = builtin(Button)
const BuiltinHistoryPage = builtin(HistoryPage)

/** The frame with the sections in a bar along the top instead of the sidebar, under BoardLab's own top bar. */
function Shell(props) {
  const { nav, onNavigate, connected, loaded, children } = props
  const [compact, setCompact] = useState(false)
  return h('div', { className: `example-shell${compact ? ' example-compact' : ''}` },
    h(TopBar, {
      connected,
      you: props.user,
      themePref: props.themePref,
      resolvedTheme: props.resolvedTheme,
      onThemePref: props.onThemePref,
      onOpenIdentity: props.onOpenIdentity,
      onToggleMobileNav: () => {},
    }),
    h('nav', { className: 'example-nav', 'aria-label': '页面' },
      h('span', { className: 'example-brand' }, 'BoardLab'),
      nav.map(item => h('button', {
        key: item.id,
        type: 'button',
        className: `example-nav-item${item.active ? ' active' : ''}`,
        'aria-current': item.active ? 'page' : undefined,
        onClick: () => onNavigate(item.id),
      }, item.icon, h('span', null, item.label), item.badge ? h('span', { className: 'example-nav-count' }, item.badge) : null)),
      h('button', {
        type: 'button',
        className: 'example-density',
        'aria-pressed': compact,
        onClick: () => setCompact(value => !value),
      }, compact ? '宽松' : '紧凑'),
    ),
    !connected && loaded ? h('p', { className: 'example-offline' }, '与 boardd 的连接中断，正在重试…') : null,
    h('main', { className: 'example-main' },
      loaded ? children : h(ShellStatus, { loadError: props.loadError, retrying: props.retrying, onRetry: props.onRetry })),
  )
}

/** BoardLab's own button with a class of this frontend, so it keeps its DOM and its ref. */
const ExampleButton = forwardRef(function ExampleButton(props, ref) {
  return h(BuiltinButton, { ...props, ref, className: `${props.className ?? ''} example-button`.trim() })
})

/** BoardLab's own history page under a heading of this frontend. */
function ExampleHistoryPage() {
  const { state, you } = useShell()
  const held = state.boards.filter(board => board.lease?.holder === you).length
  return h('div', { className: 'example-history' },
    h('section', { className: 'example-history-head' },
      h('h2', null, '示例外观 · 使用记录'),
      h('p', null, `共 ${state.boards.length} 块板子，你拿着其中 ${held} 块的锁。`)),
    h(BuiltinHistoryPage),
  )
}

export default defineFrontend({
  components: {
    Shell,
    Button: ExampleButton,
    HistoryPage: ExampleHistoryPage,
  },
})
