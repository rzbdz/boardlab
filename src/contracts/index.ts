/**
 * The contracts a provider can offer and a client can ask for. Each one is a versioned shape: methods, which of them
 * change hardware, and the input schema of each. A method marked `mutating` may only run under a lease, and the router
 * enforces that; a provider cannot opt out.
 */
import { canonical, parseContract } from './version.ts'
import type { Schema } from './schema.ts'

export interface MethodSpec {
  /** One line shown to a person choosing what to do. */
  about: string
  /** Changes the target's state or hardware, so it needs a lease and is recorded as a run. */
  mutating: boolean
  /** A long method the caller may stop through its run. */
  cancellable?: boolean
  input?: Schema
}

export interface ContractSpec {
  version: string
  about: string
  methods: Record<string, MethodSpec>
}

const nothing: Schema = { type: 'object', properties: {}, additionalProperties: false }
const targetInput: Schema = {
  type: 'object',
  properties: { target: { type: 'string', minLength: 1 } },
  required: ['target'],
  additionalProperties: false,
}
const moduleEventTypes = ['changed', 'scan', 'lease-granted', 'lease-stolen']
const moduleEventSubscription: Schema = {
  type: 'object',
  properties: { types: { type: 'array', items: { type: 'string', enum: moduleEventTypes } } },
  required: ['types'],
  additionalProperties: false,
}

export const CONTRACTS: Record<string, ContractSpec> = {
  'module.state@1': {
    version: '1.0',
    about: '模块自己的持久状态',
    methods: {
      get: { about: '读取模块状态', mutating: false, input: { type: 'object', properties: { key: { type: 'string', minLength: 1 } }, required: ['key'], additionalProperties: false } },
      put: { about: '保存模块状态', mutating: false, input: { type: 'object', properties: { key: { type: 'string', minLength: 1 }, value: {}, secret: { type: 'boolean' } }, required: ['key', 'value'], additionalProperties: false } },
      delete: { about: '删除模块状态', mutating: false, input: { type: 'object', properties: { key: { type: 'string', minLength: 1 } }, required: ['key'], additionalProperties: false } },
    },
  },
  'module.events@1': {
    version: '1.0',
    about: '核心事件订阅',
    methods: {
      subscribe: { about: '订阅核心事件类型', mutating: false, input: moduleEventSubscription },
    },
  },
  'lab.target@1': {
    version: '1.0',
    about: '目标与别名',
    methods: {
      list: { about: '列出目标', mutating: false },
      describe: { about: '看一个目标的详情', mutating: false, input: targetInput },
    },
  },
  'lab.lease@1': {
    version: '1.0',
    about: '目标上的锁',
    methods: {
      held: { about: '看当前持有的锁', mutating: false, input: targetInput },
      authorize: { about: '确认调用者持有锁', mutating: false, input: targetInput },
    },
  },
  'lab.run@1': {
    version: '1.0',
    about: '运行记录',
    methods: {
      get: { about: '看一次运行', mutating: false, input: { type: 'object', properties: { id: { type: 'string', minLength: 1 } }, required: ['id'], additionalProperties: false } },
      list: { about: '列出运行', mutating: false },
      cancel: { about: '取消一次运行', mutating: false, input: { type: 'object', properties: { id: { type: 'string', minLength: 1 } }, required: ['id'], additionalProperties: false } },
    },
  },
  'lab.console@1': {
    version: '1.0',
    about: '目标的串口控制台',
    methods: {
      open: { about: '打开控制台', mutating: false, input: { type: 'object', properties: { history: { type: 'boolean' } }, additionalProperties: false } },
      log: { about: '读控制台历史', mutating: false, input: { type: 'object', properties: { lines: { type: 'integer', minimum: 1 } }, additionalProperties: false } },
    },
  },
  /**
   * Power control contract implemented by control modules.
   * Slot capability convention: reset capability is derived from any non-empty trimmed string value under a key
   * starting with `reset`, and download-mode capability from any non-empty trimmed string value under a key starting
   * with the download-mode prefix.
   */
  'lab.power@1': {
    version: '1.0',
    about: '目标的电源与复位',
    methods: {
      reset: { about: '复位', mutating: true, input: nothing },
      'enter-download': { about: '进入下载模式', mutating: true, input: nothing },
    },
  },
  'lab.download@1': {
    version: '1.1',
    about: '目标的下载口',
    methods: {
      stage: { about: '把一个文件交给下载口', mutating: true, input: {
        type: 'object',
        properties: {
          usbPath: { type: 'string', minLength: 1 },
          file: {
            type: 'object',
            properties: { path: { type: 'string', minLength: 1 }, sha256: { type: 'string', pattern: '^[0-9a-f]{64}$' } },
            required: ['path', 'sha256'],
            additionalProperties: false,
          },
          timeoutMs: { type: 'integer', minimum: 1 },
        },
        required: ['usbPath', 'file'],
        additionalProperties: false,
      } },
      flash: { about: '刷写目标分区', mutating: true, input: {
        type: 'object',
        properties: {
          usbPath: { type: 'string', minLength: 1 },
          partition: { type: 'string', pattern: '^[A-Za-z0-9_.:-]{1,64}$' },
          file: {
            type: 'object',
            properties: { path: { type: 'string', minLength: 1 }, sha256: { type: 'string', pattern: '^[0-9a-f]{64}$' } },
            required: ['path', 'sha256'],
            additionalProperties: false,
          },
          reboot: { type: 'boolean' },
          timeoutMs: { type: 'integer', minimum: 1 },
        },
        required: ['usbPath', 'partition', 'file'],
        additionalProperties: false,
      } },
      command: { about: '执行受控下载口命令', mutating: true, input: {
        type: 'object',
        properties: {
          usbPath: { type: 'string', minLength: 1 },
          action: { type: 'string', enum: ['erase', 'reboot', 'getvar'] },
          arg: { type: 'string', pattern: '^[A-Za-z0-9_.:-]{1,64}$' },
          timeoutMs: { type: 'integer', minimum: 1 },
        },
        required: ['usbPath', 'action'],
        additionalProperties: false,
      } },
      present: { about: '看下载口是否在', mutating: false, input: { type: 'object', properties: { usbPath: { type: 'string', minLength: 1 } }, required: ['usbPath'], additionalProperties: false } },
      status: { about: '查询下载口设备状态', mutating: false, input: { type: 'object', properties: { usbPath: { type: 'string', minLength: 1 } }, required: ['usbPath'], additionalProperties: false } },
    },
  },
  'lab.debug@1': {
    version: '1.0',
    about: '调试适配器会话',
    methods: {
      open: { about: '打开调试会话', mutating: true, input: {
        type: 'object',
        properties: {
          transport: { type: 'string', enum: ['jtag', 'swd'] },
          adapter: { type: 'string', pattern: '^[A-Za-z0-9_.:-]{1,64}$' },
          frequencyKhz: { type: 'integer', minimum: 1 },
        },
        required: ['transport', 'adapter'],
        additionalProperties: false,
      } },
      command: { about: '执行受控调试命令', mutating: true, cancellable: true, input: {
        type: 'object',
        properties: {
          sessionId: { type: 'string', minLength: 1 },
          action: { type: 'string', enum: ['scan', 'halt', 'reset', 'read-id'] },
          address: { type: 'string', pattern: '^0x[0-9a-fA-F]{1,16}$' },
          timeoutMs: { type: 'integer', minimum: 1 },
        },
        required: ['sessionId', 'action'],
        additionalProperties: false,
      } },
      close: { about: '关闭调试会话', mutating: true, input: { type: 'object', properties: { sessionId: { type: 'string', minLength: 1 } }, required: ['sessionId'], additionalProperties: false } },
    },
  },
}

/** The contract `text` names, whatever minor version it carries; throws when there is no such contract. */
export function contractFor(text: string): ContractSpec {
  const key = canonical(text)
  const spec = CONTRACTS[key]
  if (!spec) throw new Error(`没有这个契约：${text}`)
  return spec
}

export { checkCompatible, compatible, parseContract, sameMajor } from './version.ts'
export type { Schema } from './schema.ts'
