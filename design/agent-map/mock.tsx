import { Settings } from 'lucide-react'
import { Tabs, FolderChoice, Pickers } from './Tabs'
import { Team } from './Team'
import React, { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { ClaudeIcon, OpenAIIcon } from '@/components/status-bar/accounts/provider-icons'
import gemini from '@/../../shared/agent-icons/gemini.png'
import {
  ChevronRight,
  ChevronDown,
  Check,
  CircleCheck,
  CirclePause,
  CircleHelp,
  RotateCw,
  Sun,
  Moon,
  Network,
  ArrowUp,
  Folder,
  MessageSquare,
  CircleDashed,
  ListChecks,
  Clock3,
  ArrowLeft,
  MessagesSquare,
  Square,
  CheckCheck
} from 'lucide-react'
const records = [
  [
    'Director',
    'Opus 4.7',
    'Working',
    'Reviewing launch checks',
    'Data and UI are still testing. Growth has a question about the invite list.'
  ],
  [
    'Data',
    'GPT 6.1',
    'Working',
    'Checking quote delays',
    'A replay showed prices can arrive out of order. I am checking that the older price is ignored.'
  ],
  [
    'UI',
    'Opus 4.7',
    'Working',
    'Testing the watchlist',
    'The laptop view fits. I am checking that larger text leaves room for the price and the time.'
  ],
  [
    'Growth',
    'GPT 6.1',
    'Waiting for you',
    'Who gets the invite?',
    'The welcome note is ready. Should I prepare it for the pilot group or everyone on the waitlist? No invites have been sent.'
  ],
  [
    'Replay',
    'GPT 6.1',
    'Working',
    'Replaying late quotes',
    'I am replaying two quotes for the same stock in reverse order. The newer price should stay on screen.'
  ],
  [
    'Clock',
    'Sonnet 4.6',
    'Done',
    'Verified timestamps',
    'All 24 timestamps matched the exchange clock, including the opening trade.'
  ],
  [
    'Layout',
    'GPT 6.1',
    'Done',
    'Checked six widths',
    'The price column stays visible at all six widths. Long company names now shorten first.'
  ],
  [
    'Contrast',
    'Gemini Pro',
    'Working',
    'Comparing both themes',
    'I am comparing the stale price label against the light and dark backgrounds.'
  ],
  [
    'Copy',
    'Sonnet 4.6',
    'Done',
    'Drafted the welcome note',
    'The draft explains how to open a watchlist and add a first stock. It is ready for review.'
  ],
  [
    'Invites',
    'GPT 6.1',
    'Stopped',
    'Paused before sending',
    'The invite list is still undecided. I stopped before sending any messages.'
  ],
  [
    'Speed',
    'GPT 6 Luna',
    'Working',
    'Looking at what is running',
    'I only close what our own agents left running. Anything else I ask you first.'
  ]
]
const BASE = records.length
const social = () => [
  'Social',
  'Sonnet 4.6',
  'Working',
  'Answering replies on X',
  'I check the account every few minutes, answer replies and keep the queue of posts full. I stay on until you remove me.',
  'Run our X account. Answer replies and keep posts going out.'
]
records.push(social())
const areas = [
  [
    'Verify timestamps',
    'Ignore late quotes',
    'Replay the market open',
    'Show the time of the last trade'
  ],
  ['Fit the laptop view', 'Check both themes'],
  ['Draft the welcome note', 'Choose the invite list', 'Send invites']
]
const info = {
  '00': [
    'Clock',
    'Data · Clock · 2:02 PM',
    'Compare the time on every stored price with the exchange clock, including the opening and closing trade.',
    'All times match to the second on a full trading day.',
    'All 24 times matched.'
  ],
  '01': [
    'Replay',
    'Data · Replay · started 2:08 PM',
    'Prices can arrive in the wrong order. When an older price comes in after a newer one, the screen must keep the newer one. Found when two prices for the same stock arrived 3 seconds apart.',
    'A replay of 500 mixed up prices never shows an older price, on the watchlist and on the stock page.',
    'The fix is in. The replay is running, 312 of 500 so far.'
  ],
  '02': [
    'Data',
    'Data · not started',
    'Play back the first five minutes of a real trading day, when most prices arrive at once, and watch for gaps and delays.',
    'No missing price, and none more than one second late.',
    'Waits for "Ignore late quotes", because both change the same part.'
  ],
  '03': [
    'Data',
    'Data · built 2:12 PM',
    'Next to every price, the time of the trade it came from, so an old price is easy to spot.',
    'You see the time next to the price in the next update.',
    'Built and tested. It goes in with the next update.'
  ],
  '10': [
    'Layout',
    'UI · Layout · 1:51 PM',
    'The price column disappeared on small laptops. Long company names should get shorter first.',
    'Nothing is cut at six screen widths, from 1280 to 3440.',
    'Checked at all six.'
  ],
  '11': [
    'Contrast',
    'UI · Contrast · started 2:11 PM',
    'Read every label on the light and the dark background. The grey "old price" label is hard to read on white.',
    'Every label passes the standard contrast check in both.',
    'Dark is finished. Light has two labels left.'
  ],
  '20': [
    'Copy',
    'Growth · Copy · 1:58 PM',
    'A short note that shows a new person how to open a watchlist and add a first stock.',
    'Under 80 words, read once by you.',
    'Waiting for the invite list before it goes out.'
  ],
  '21': [
    'Growth',
    'Growth · waiting for you',
    'Decide who gets the first invites: the 12 people of the pilot group, or all 140 on the waitlist. The Director suggests the pilot group until the price checks pass.',
    'You pick one.',
    'Waiting for your answer since 2:16 PM.'
  ],
  '22': [
    'Invites',
    'Growth · stopped',
    'Send the welcome note to the list you chose, ten at a time, and watch for mails that come back.',
    'Everyone on the list has it, and replies are noted.',
    'Stopped on purpose until the list is chosen.'
  ]
}
const older = [
  ['Connect the price feed', 'Wed'],
  ['Set up the test account', 'Wed'],
  ['Write the pilot plan', 'Tue'],
  ['Pick three pilot stocks', 'Tue']
]
function Icon({ i }) {
  const model = records[i][1]
  return (
    <span className="maker">
      {model.startsWith('GPT') ? (
        <OpenAIIcon size={16} />
      ) : model.startsWith('Gemini') ? (
        <img alt="Google" src={gemini} />
      ) : (
        <ClaudeIcon size={16} />
      )}
    </span>
  )
}
function Status({ i }) {
  const s = records[i][2],
    S =
      s === 'Working'
        ? CircleDashed
        : s === 'Done'
          ? CircleCheck
          : s === 'Stopped'
            ? CirclePause
            : CircleHelp
  return (
    <span className={'status ' + s.split(' ')[0]}>
      <S />
      {s}
    </span>
  )
}
function Count({ to }) {
  const [n, set] = useState(to),
    at = React.useRef(to)
  React.useEffect(() => {
    const a = at.current,
      t0 = performance.now()
    let f
    const go = (t) => {
      const k = Math.min(1, (t - t0) / 700),
        v = a + (to - a) * (1 - Math.pow(1 - k, 3))
      at.current = v
      set(Math.round(v))
      if (k < 1) f = requestAnimationFrame(go)
    }
    f = requestAnimationFrame(go)
    return () => cancelAnimationFrame(f)
  }, [to])
  return (
    <>
      <span
        className="meter"
        style={{ background: `conic-gradient(var(--muted-foreground) ${n}%,var(--accent) 0)` }}
      />
      {n}%
    </>
  )
}
function App() {
  const [sel, set] = useState(0),
    [dark, change] = useState(true),
    [map, show] = useState(false),
    [expanded, fold] = useState([true, false, false]),
    [checked, mark] = useState(['00', '10', '20']),
    [filed, file] = useState(['10', '20']),
    [filing, setFiling] = useState([]),
    [r, reload] = useState({}),
    [draft, type] = useState({}),
    [messages, send] = useState({})
  const [epoch, replay] = useState(Date.now)
  const [shown, showNodes] = useState(1)
  const finishers = React.useRef([]),
    autos = React.useRef([])
  React.useEffect(() => {
    const T = (autos.current = [
      [9000, () => setFiling(['00'])],
      [
        9480,
        () => {
          file((x) => [...x, '00'])
          setFiling([])
        }
      ],
      [15000, () => mark((x) => [...x, '01'])],
      [22000, () => setFiling(['01'])],
      [
        22480,
        () => {
          file((x) => [...x, '01'])
          setFiling([])
        }
      ]
    ].map(([ms, f]) => setTimeout(f, ms)))
    records.length = BASE
    records.push(social())
    mark(['00', '10', '20'])
    file(['10', '20'])
    setOver({})
    setGone([])
    setEnding(false)
    finishers.current.forEach(clearTimeout)
    setFiling([])
    return () => T.forEach(clearTimeout)
  }, [epoch])
  React.useEffect(() => {
    showNodes(1)
    const timers = records.map((_, i) => setTimeout(() => showNodes(i + 1), i * 160))
    return () => timers.forEach(clearTimeout)
  }, [epoch])
  const [over, setOver] = useState({}),
    [gone, setGone] = useState([]),
    [ending, setEnding] = useState(false)
  const [gen, setGen] = useState({}),
    [opt, setOpt] = useState(null),
    [notes, note] = useState([]),
    [left, setLeft] = useState({}),
    [, redraw] = useState(0)
  const selRef = React.useRef(0)
  selRef.current = sel
  React.useEffect(() => {
    const on = (e) => {
      const d = e.detail
      if (d.start) {
        setOpt({ at: Date.now(), text: d.text })
        note((x) => [
          ...x,
          'I started Speed to free up the computer. It only closes what our own agents left running.'
        ])
      } else if (d.done) {
        setOpt((x) => ({ ...x, text: d.text, done: true, end: Date.now() }))
        note((x) => [...x, d.say])
        const go = () => {
          if (selRef.current === 10) {
            setTimeout(go, 1000)
            return
          }
          setOpt((x) => ({ ...x, leaving: true }))
          setTimeout(() => setOpt(null), 580)
        }
        setTimeout(go, 3200)
      } else setOpt((x) => ({ ...x, text: d.text }))
    }
    addEventListener('speed', on)
    return () => removeEventListener('speed', on)
  }, [])
  React.useEffect(() => {
    const b = document.querySelector('.chat .scroll')
    if (b && notes.length) b.scrollTo({ top: b.scrollHeight, behavior: 'smooth' })
  }, [notes.length])
  const nodes = records.map(([name, model, state, line], i) => ({
    id: String(i),
    name,
    agent: model.startsWith('GPT') ? 'codex' : model.startsWith('Gemini') ? 'gemini' : 'claude',
    state,
    line: i === 1 && shown < 9 ? 'Reading exchange timestamps' : line,
    model,
    start: epoch - 89000 + 5000 * i,
    end: state === 'Done' || state === 'Stopped' ? epoch - 4000 : undefined,
    parent: i === 0 ? null : i <= 3 || i >= BASE ? '0' : String(1 + Math.floor((i - 4) / 2)),
    kept: i >= BASE,
    bg: i === BASE ? 2 : 1,
    steps:
      i === 1
        ? [
            'Read the watchlist',
            'Checked market hours',
            'Loaded sample trades',
            'Matched tickers',
            'Sorted quotes',
            'Compared timestamps',
            'Started replay'
          ]
        : []
  }))
  Object.assign(nodes[0], { session: gen[0] || 0 })
  nodes.forEach((n, i) => {
    n.session = gen[i] || 0
    if (r[i] && r[i] < 5) {
      n.line = [
        '',
        'Writing the handover',
        'New session is reading it',
        'Picking up where it stopped',
        'Picking up where it stopped'
      ][r[i]]
      n.state = 'Working'
      n.end = undefined
    }
  })
  nodes.forEach((n, i) => {
    if (over[i]) Object.assign(n, over[i])
  })
  const speed = nodes.splice(BASE - 1, 1)[0]
  const live = nodes.filter((n, k) => (k < shown || n.kept) && !gone.includes(n.id))
  if (opt) {
    Object.assign(speed, {
      parent: '0',
      state: opt.done ? 'Done' : 'Working',
      line: opt.text,
      start: opt.at,
      end: opt.done ? opt.end : undefined,
      leaving: opt.leaving
    })
    live.push(speed)
    if (!opt.done) nodes[0].line = 'Making room on the computer'
  }
  const board = {
    run: 'preview',
    nodes: live,
    areas: areas.map((tasks, i) => ({
      id: String(i),
      name: records[i + 1][0],
      manager: String(i + 1),
      checks: tasks.map((text, j) => {
        const id = '' + i + j,
          d = info[id]
        return {
          id,
          text,
          when: 'Today',
          filed: filed.includes(id),
          fresh: filed.indexOf(id) > 1,
          at: 100 + filed.indexOf(id),
          filing: filing.includes(id),
          state: checked.includes(id) ? 'done' : i < 2 && j === 1 ? 'doing' : 'open',
          ready: id === '03' && !checked.includes(id),
          revision: 0,
          detail: {
            agent: d[0],
            meta: d[1],
            what: d[2],
            done: d[3],
            now:
              id === '01' && checked.includes(id)
                ? '500 of 500, the newer price always stayed.'
                : d[4]
          }
        }
      })
    }))
  }
  records.slice(BASE).forEach((x, k) => {
    const id = String(BASE + k)
    if (!gone.includes(id))
      board.areas.push({
        id: 'k' + id,
        name: x[0],
        manager: id,
        checks:
          k === 0 && x[0] === 'Social'
            ? [
                {
                  id: 's0',
                  text: 'Answer replies on X',
                  when: 'Today',
                  filed: false,
                  fresh: false,
                  at: 0,
                  filing: false,
                  state: 'doing',
                  assignee: id,
                  revision: 0,
                  detail: {
                    agent: 'Social',
                    meta: 'Social · always on',
                    what: 'Every reply to our account gets an answer the same day. Questions about the product go to you first.',
                    done: 'It never ends. Social keeps doing it until you remove Social.',
                    now: '14 replies answered today, 2 waiting for you.'
                  }
                }
              ]
            : []
      })
  })
  board.areas[0].checks.push(
    ...older.map(([text, when], k) => ({
      id: 'o' + k,
      text,
      when,
      at: 9 - k,
      filed: true,
      state: 'done',
      revision: 0,
      detail: {
        agent: 'Data',
        meta: 'Data · ' + when,
        what: 'Part of getting the pilot ready.',
        done: 'It works on the pilot setup.',
        now: ''
      }
    }))
  )
  const finish = () => {
    setEnding(true)
    autos.current.forEach(clearTimeout)
    const at = (ms, f) => finishers.current.push(setTimeout(f, ms)),
      say = (i, v) => setOver((x) => ({ ...x, [i]: { ...x[i], ...v } })),
      end = (i, line) => say(i, { state: 'Done', line, end: Date.now() })
    const leave = (...ids) => {
      ids.forEach((i) => say(i, { leaving: true }))
      setTimeout(() => {
        setGone((x) => [...x, ...ids.map(String)])
        if (ids.includes(selRef.current)) pick(0)
      }, 580)
    }
    const tick = (...ids) => mark((x) => [...new Set([...x, ...ids])]),
      away = (...ids) => {
        setFiling(ids)
        setTimeout(() => {
          file((x) => [...new Set([...x, ...ids])])
          setFiling([])
        }, 480)
      }
    at(300, () => {
      end(4, '500 of 500 held')
      tick('00', '01')
    })
    at(1500, () => tick('02', '03'))
    at(2300, () => leave(4, 5))
    at(3300, () => {
      end(1, 'All prices checked')
      away('00', '01', '02', '03')
    })
    at(4900, () => leave(1))
    at(3800, () => {
      end(7, 'Both themes read well')
      tick('11')
    })
    at(5400, () => leave(6, 7))
    at(6500, () => {
      end(2, 'Ready on every screen')
      away('10', '11')
    })
    at(8000, () => leave(2))
    at(6900, () => {
      say(3, { state: 'Working', line: 'You chose the pilot group' })
      tick('21')
      say(9, { state: 'Working', line: 'Sending to 12 people', start: Date.now(), end: undefined })
    })
    at(9200, () => {
      end(9, '12 of 12 sent')
      tick('22')
    })
    at(10700, () => leave(8, 9))
    at(11800, () => {
      end(3, 'Everyone has the note')
      away('20', '21', '22')
    })
    at(13400, () => leave(3))
    at(14100, () => {
      say(0, { state: 'Ready', line: 'Everything is done' })
      note((x) => [
        ...x,
        'Everything on the list is done, and all 12 people have the note. The teams are closed.' +
          (records.length > BASE ? ' The managers you keep on stay on.' : '') +
          ' What is next?'
      ])
    })
  }
  const pick = (i) => {
    set(i)
    show(false)
  }
  const addManager = ({ name, job, model }) => {
    const i = records.length
    records.push([
      name,
      model,
      'Working',
      'Getting started',
      'I am set up and I stay on until you remove me.' + (job ? ' I look after this: ' + job : ''),
      job || 'Stay on and look after ' + name + '.'
    ])
    redraw((x) => x + 1)
    note((x) => [...x, name + ' is on the map. It stays on until you remove it or tell me to.'])
    pick(i)
    if (job)
      setTimeout(
        () =>
          setOver((x) => ({
            ...x,
            [i]: { ...x[i], line: job.length > 44 ? job.slice(0, 42).trimEnd() + '…' : job }
          })),
        2600
      )
  }
  const removeManager = (n) => {
    const i = Number(n.id),
      name = records[i][0],
      k = n.bg || 0
    setOver((x) => ({
      ...x,
      [i]: {
        ...x[i],
        closing: true,
        state: 'Working',
        line: k ? 'Stopping ' + k + ' background task' + (k > 1 ? 's' : '') : 'Closing'
      }
    }))
    setTimeout(
      () =>
        setOver((x) => ({
          ...x,
          [i]: {
            ...x[i],
            state: 'Done',
            line: k ? 'Background tasks stopped' : 'Closed',
            end: Date.now()
          }
        })),
      1900
    )
    setTimeout(() => setOver((x) => ({ ...x, [i]: { ...x[i], leaving: true } })), 2900)
    setTimeout(() => {
      setGone((x) => [...x, String(i)])
      if (selRef.current === i) pick(0)
      note((x) => [
        ...x,
        name +
          ' is removed.' +
          (k ? ' Its ' + k + ' background task' + (k > 1 ? 's are' : ' is') + ' stopped.' : '')
      ])
    }, 3480)
  }
  const agent = records[sel],
    phase = r[sel] || 0
  function run() {
    const s = sel,
      set5 = (i) => reload((x) => ({ ...x, [s]: i }))
    set5(1)
    setTimeout(() => set5(2), 1900)
    setTimeout(() => {
      set5(3)
      setGen((x) => ({ ...x, [s]: (x[s] || 0) + 1 }))
      if (s === 0) note((x) => [...x, 0])
    }, 3900)
    setTimeout(() => setLeft((x) => ({ ...x, [s]: 4 })), 4500)
    setTimeout(() => set5(4), 5400)
    setTimeout(() => set5(0), 8200)
  }
  const used = left[sel] ?? 86
  const Node = ({ i }) => (
    <Button
      variant="ghost-inset"
      data-current={sel === i}
      aria-pressed={sel === i}
      className={'node ' + (i > 3 ? 'worker' : '')}
      onClick={() => pick(i)}
    >
      <span className="who">
        <Icon i={i} />
        <strong>{records[i][0]}</strong>
        <span className="model">{records[i][1]}</span>
      </span>
      <span className="line">{records[i][3]}</span>
      <Status i={i} />
    </Button>
  )
  const say = (q, a, t) => (
    <div className="pair">
      <div className="user">{q}</div>
      <div className="author">
        <Icon i={sel} />
        <strong>{agent[0]}</strong>
        <small>{t}</small>
      </div>
      <p>{a}</p>
    </div>
  )
  const post = () => {
    if (!draft[sel]?.trim()) return
    send({ ...messages, [sel]: [...(messages[sel] || []), draft[sel]] })
    type({ ...draft, [sel]: '' })
  }
  const [active, activate] = useState('b')
  const [tabs, setTabs] = useState([
    { id: 'a', folder: '/home/demo/Pilot', state: 'Waiting for you' },
    { id: 'b', folder: '/home/demo/Market', state: 'Idle' },
    { id: 'c', terminal: true, folder: '/home/demo/Market', state: 'Idle' }
  ])
  const [last, remember] = useState('b')
  const choose = (id) => {
    activate(id)
    if (!tabs.find((t) => t.id === id)?.terminal) remember(id)
  }
  const term = tabs.find((t) => t.id === active)?.terminal,
    fresh = last !== 'a'
  const sample = fresh
    ? {
        run: 'empty',
        nodes: [
          { ...nodes[0], state: 'Idle', line: 'Ready', model: 'Haiku 5.5', bg: 0, steps: [] }
        ],
        areas: []
      }
    : board
  return (
    <main className={map ? 'mapOnly' : ''}>
      <section className="chat">
        <header>
          <Tabs
            tabs={tabs}
            active={active}
            pick={choose}
            close={(id) => {
              if (tabs.length > 1) {
                setTabs(tabs.filter((t) => t.id !== id))
                if (active === id) choose(tabs.find((t) => t.id !== id).id)
              }
            }}
            move={(a, b) => {
              const next = tabs.slice()
              next.splice(
                tabs.findIndex((t) => t.id === b),
                0,
                ...next.splice(
                  tabs.findIndex((t) => t.id === a),
                  1
                )
              )
              setTabs(next)
            }}
            create={(terminal) => {
              const id = String(Date.now())
              setTabs([...tabs, { id, terminal, folder: '/home/demo/Market', state: 'Idle' }])
              activate(id)
              if (!terminal) remember(id)
            }}
          />
          <span className="spacer" />
          <Button variant="ghost" size="sm" className="short" onClick={() => show(true)}>
            <Network />
            Map
          </Button>
          <Button
            variant="outline"
            size="sm"
            className="reload"
            data-on={phase > 0 && phase < 4}
            disabled={phase > 0 && phase < 4}
            onClick={run}
          >
            <RotateCw />
            {phase > 0 && phase < 4 ? 'Reloading' : 'Reload'}
          </Button>
        </header>
        {term ? (
          <div className="scroll">
            <article>
              <code>demo@ubuntu:~/Market$ </code>
            </article>
          </div>
        ) : fresh ? (
          <>
            <div className="scroll" />
            <footer>
              <div className="summary">
                <span className="status Idle">
                  <CircleCheck />
                  Idle
                </span>
                <span>Ready</span>
              </div>
              <div className="composer">
                <textarea autoFocus placeholder="Message Director" />
                <div className="bottom">
                  <Pickers
                    folder={
                      <FolderChoice
                        folder="/home/demo/Market"
                        recent={['/home/demo/Market', '/home/demo/Pilot']}
                      />
                    }
                    model={
                      <select>
                        <option>Haiku 5.5</option>
                      </select>
                    }
                    effort={
                      <select className="effort">
                        <option>Default effort</option>
                      </select>
                    }
                  />
                  <Button variant="composer-primary" size="icon-round" disabled>
                    <ArrowUp />
                  </Button>
                </div>
              </div>
            </footer>
          </>
        ) : (
          <>
            <div className="scroll" key={sel}>
              <article>
                {sel === 0 ? (
                  <>
                    {say(
                      'Get the watchlist ready for the pilot. Keep invites on hold.',
                      'I split the checks across three teams. Data is testing prices, UI is checking the watchlist, and Growth is preparing the welcome note.',
                      '2:06 PM'
                    )}
                    <div className="events">
                      {[1, 2, 3].map((i) => (
                        <button key={i} onClick={() => pick(i)}>
                          <Icon i={i} />
                          {records[i][0]}
                          <span>
                            {['', 'Quote accuracy', 'Watchlist layout', 'Pilot invitations'][i]}
                          </span>
                          <ChevronRight />
                        </button>
                      ))}
                    </div>
                    {say(
                      'What still needs me?',
                      <>
                        <strong>Choose the invite list.</strong> Growth can prepare the pilot group
                        or the full waitlist. I recommend the pilot group until the price checks
                        pass.
                      </>,
                      '2:18 PM'
                    )}
                    <Button
                      className="question"
                      variant="outline"
                      size="sm"
                      onClick={() => pick(3)}
                    >
                      <MessagesSquare />
                      Open Growth
                      <ChevronRight />
                    </Button>
                  </>
                ) : (
                  <>
                    {say(
                      [
                        '',
                        'Check quote accuracy before the pilot.',
                        'Make sure the watchlist works on small screens.',
                        'Prepare the welcome note. Hold all invites.',
                        'Can late quotes replace newer prices?',
                        'Compare the timestamps with the exchange.',
                        'Check the watchlist at every width.',
                        'Check the labels in both themes.',
                        'Draft a short welcome note.',
                        'Wait until we agree on the list.',
                        'Free up the computer.'
                      ][sel] ?? agent[5],
                      agent[4],
                      '2:18 PM'
                    )}
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => pick(sel < 4 || sel > 9 ? 0 : Math.floor((sel - 4) / 2) + 1)}
                    >
                      <ArrowLeft />
                      {records[sel < 4 || sel > 9 ? 0 : Math.floor((sel - 4) / 2) + 1][0]}
                    </Button>
                  </>
                )}
                {sel === 0 &&
                  notes.map((x, k) =>
                    x === 0 ? (
                      <div className="carry" key={'n' + k}>
                        <span>New session, same work</span>
                      </div>
                    ) : (
                      <div key={'n' + k} className="pair note">
                        <div className="author">
                          <Icon i={0} />
                          <strong>Director</strong>
                          <small>now</small>
                        </div>
                        <p>{x}</p>
                      </div>
                    )
                  )}
                {sel > 0 && gen[sel] ? (
                  <div className="carry" key={'c' + gen[sel]}>
                    <span>New session, same work</span>
                  </div>
                ) : null}
                {(messages[sel] || []).map((m, k) => (
                  <div key={k} className="user">
                    {m}
                  </div>
                ))}
              </article>
            </div>
            <footer>
              <div className="summary" aria-live="polite">
                {phase ? (
                  <>
                    <CheckCheck />
                    <span>
                      {
                        [
                          '',
                          'Writing the handover',
                          'New session is reading it',
                          'Switching over',
                          'Everything carried over'
                        ][phase]
                      }
                    </span>
                  </>
                ) : over[sel] ? (
                  <span>{over[sel].line}</span>
                ) : (
                  <>
                    <Status i={sel} />
                    <span>{agent[3]}</span>
                  </>
                )}
              </div>
              <div className="composer">
                <textarea
                  value={draft[sel] || ''}
                  onChange={(e) => type({ ...draft, [sel]: e.target.value })}
                  placeholder={'Message ' + agent[0]}
                  aria-label={'Message ' + agent[0]}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault()
                      post()
                    }
                  }}
                />
                <div className="bottom">
                  <Icon i={sel} />
                  {agent[1]}
                  <span className="spacer" />
                  <Count to={used} />
                  <Button
                    aria-label="Add preview message"
                    variant="composer-primary"
                    size="icon-round"
                    disabled={!draft[sel]?.trim()}
                    onClick={post}
                  >
                    <ArrowUp />
                  </Button>
                </div>
              </div>
            </footer>
          </>
        )}
        <button className="settings-gear">
          <Settings />
        </button>
      </section>
      <aside>
        <Team
          key={epoch}
          rename={(n, name) => {
            records[Number(n.id)][0] = name
            redraw((x) => x + 1)
          }}
          add={addManager}
          remove={removeManager}
          terminal={term}
          board={sample}
          selected={String(sel)}
          select={(n) => pick(Number(n.id))}
          tell={(item) => {
            pick(0)
            type((x) => ({ ...x, 0: 'About "' + item.text + '": ' }))
            setTimeout(() => {
              const b = document.querySelector('.composer textarea')
              b?.focus()
              b?.setSelectionRange(999, 999)
            }, 60)
          }}
          controls={
            <>
              <Button className="short" variant="ghost" size="sm" onClick={() => show(false)}>
                Chat
              </Button>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="Theme"
                onClick={() => {
                  document.documentElement.classList.toggle('dark')
                  change(!dark)
                }}
              >
                {dark ? <Sun /> : <Moon />}
              </Button>
            </>
          }
        />
      </aside>
    </main>
  )
}
createRoot(document.getElementById('root')).render(<App />)
