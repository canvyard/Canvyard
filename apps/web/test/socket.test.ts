import { afterEach, beforeEach, describe, it, mock } from 'node:test'
import assert from 'node:assert/strict'
import { DaemonSocket } from '../src/api/socket.ts'

class TestSocket extends EventTarget {
  static readonly CONNECTING = 0
  static readonly OPEN = 1
  static readonly CLOSED = 3
  static instances: TestSocket[] = []
  readyState = TestSocket.CONNECTING
  sent: string[] = []
  closeCount = 0
  readonly url: string
  constructor(url: string) { super(); this.url = url; TestSocket.instances.push(this) }
  open() { this.readyState = TestSocket.OPEN; this.dispatchEvent(new Event('open')) }
  message(data: string) { this.dispatchEvent(new MessageEvent('message', { data })) }
  send(data: string) { this.sent.push(data) }
  close() { this.closeCount++; this.readyState = TestSocket.CLOSED; this.dispatchEvent(new Event('close')) }
}

describe('daemon connection lifecycle', () => {
  const clients: DaemonSocket[] = []
  let originalWindow: PropertyDescriptor | undefined, originalSocket: PropertyDescriptor | undefined
  const client = () => { const socket = new DaemonSocket(); clients.push(socket); return socket }
  beforeEach(() => {
    originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')
    originalSocket = Object.getOwnPropertyDescriptor(globalThis, 'WebSocket')
    mock.timers.enable({ apis: ['setTimeout'] })
    TestSocket.instances = []
    Object.defineProperty(globalThis, 'WebSocket', { configurable: true, value: TestSocket })
    Object.defineProperty(globalThis, 'window', { configurable: true, value: {
      location: { protocol: 'http:', host: '127.0.0.1:5173' },
      setTimeout: (callback: () => void, delay: number) => setTimeout(callback, delay),
      clearTimeout: (timer: ReturnType<typeof setTimeout>) => clearTimeout(timer),
    } })
  })
  afterEach(() => {
    for (const socket of clients.splice(0)) socket.disconnect()
    mock.timers.reset()
    if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow)
    else Reflect.deleteProperty(globalThis, 'window')
    if (originalSocket) Object.defineProperty(globalThis, 'WebSocket', originalSocket)
    else Reflect.deleteProperty(globalThis, 'WebSocket')
  })

  it('keeps one page-owned socket across subscriber remounts and sends buffered requests exactly once', () => {
    const socket = client(), states: string[] = []
    const off = socket.onStateChange(state => states.push(state))
    socket.connect(); socket.connect()
    socket.send({ type: 'sessions.sync', workspaceId: 'w' })
    assert.equal(TestSocket.instances.length, 1)
    const connection = TestSocket.instances[0]!
    assert.equal(connection.url, 'ws://127.0.0.1:5173/ws')
    connection.open(); off()
    const newStates: string[] = []
    const offAgain = socket.onStateChange(state => newStates.push(state))
    socket.connect()
    assert.deepEqual(states, ['disconnected', 'connecting', 'connected'])
    assert.deepEqual(newStates, ['connected'], 'A fresh UI subscriber reads the actual connection, not a disconnected default')
    assert.equal(TestSocket.instances.length, 1)
    assert.equal(connection.closeCount, 0)
    assert.deepEqual(connection.sent.map(value => JSON.parse(value)), [{ type: 'sessions.sync', workspaceId: 'w' }])
    mock.timers.tick(20_000)
    assert.equal(socket.getState(), 'connected', 'The upgrade timeout must be cleared when connected')
    offAgain()
  })

  it('recovers after a daemon closes, resets backoff after recovery, and ignores retired connection messages', () => {
    const socket = client(), received: string[] = []
    socket.subscribe(message => received.push(message.type))
    socket.connect()
    const first = TestSocket.instances[0]!
    first.open(); first.close()
    assert.equal(socket.getState(), 'disconnected')
    mock.timers.tick(349); assert.equal(TestSocket.instances.length, 1)
    mock.timers.tick(1); assert.equal(TestSocket.instances.length, 2)
    const second = TestSocket.instances[1]!
    second.open()
    first.message('{"type":"hello","version":"old"}')
    second.message('{"type":"hello","version":"current"}')
    assert.deepEqual(received, ['hello'])
    second.close(); mock.timers.tick(350)
    assert.equal(TestSocket.instances.length, 3, 'A recovered connection resets the retry delay')
  })

  it('retires a stalled upgrade and retries instead of staying CONNECTING forever', () => {
    const socket = client()
    socket.connect()
    const stalled = TestSocket.instances[0]!
    mock.timers.tick(9_999); assert.equal(socket.getState(), 'connecting')
    mock.timers.tick(1)
    assert.equal(socket.getState(), 'disconnected')
    assert.equal(stalled.closeCount, 1)
    mock.timers.tick(350)
    assert.equal(TestSocket.instances.length, 2)
    TestSocket.instances[1]!.open()
    stalled.open()
    assert.equal(socket.getState(), 'connected', 'Late callbacks from a retired upgrade cannot change the replacement')
  })

  it('retries transport errors even if no close event arrives, and cancels all retries on explicit disconnect', () => {
    const socket = client()
    socket.connect()
    TestSocket.instances[0]!.dispatchEvent(new Event('error'))
    assert.equal(socket.getState(), 'disconnected')
    mock.timers.tick(350)
    assert.equal(TestSocket.instances.length, 2)
    socket.disconnect()
    mock.timers.tick(60_000)
    assert.equal(TestSocket.instances.length, 2)
    assert.equal(socket.getState(), 'disconnected')
  })
})
