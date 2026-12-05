/**
 * The JSON-schema subset the contracts use. It is deliberately small: a contract describes object methods, so there
 * are no references, no unions and no conditionals to interpret. Every error carries the path it was found at, which
 * is what a caller needs to fix its input.
 */
export interface Schema {
  type?: 'object' | 'array' | 'string' | 'number' | 'integer' | 'boolean' | 'null'
  properties?: Record<string, Schema>
  required?: string[]
  additionalProperties?: boolean
  items?: Schema
  enum?: unknown[]
  minLength?: number
  minimum?: number
  pattern?: string
}

export interface ValidationError { path: string, message: string }

const typeOf = (value: unknown): string => {
  if (value === null) return 'null'
  if (Array.isArray(value)) return 'array'
  return typeof value
}

function fits(type: NonNullable<Schema['type']>, value: unknown): boolean {
  if (type === 'integer') return typeof value === 'number' && Number.isInteger(value)
  return typeOf(value) === type
}

/** Every mismatch in `value`, in the order the schema lists its fields; an empty list means it fits. */
export function validate(schema: Schema, value: unknown, path = '$'): ValidationError[] {
  const errors: ValidationError[] = []
  if (schema.type && !fits(schema.type, value)) {
    return [{ path, message: `应该是 ${schema.type}` }]
  }
  if (schema.enum && !schema.enum.some(item => item === value)) {
    errors.push({ path, message: `只能是 ${schema.enum.join('、')}` })
  }
  if (typeof value === 'string') {
    if (schema.minLength !== undefined && value.length < schema.minLength) errors.push({ path, message: `至少要 ${schema.minLength} 个字符` })
    if (schema.pattern && !new RegExp(schema.pattern).test(value)) errors.push({ path, message: `要匹配 ${schema.pattern}` })
  }
  if (typeof value === 'number' && schema.minimum !== undefined && value < schema.minimum) {
    errors.push({ path, message: `不能小于 ${schema.minimum}` })
  }
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    const object = value as Record<string, unknown>
    for (const [key, child] of Object.entries(schema.properties ?? {})) {
      if (key in object) errors.push(...validate(child, object[key], `${path}.${key}`))
      else if (schema.required?.includes(key)) errors.push({ path: `${path}.${key}`, message: '不能为空' })
    }
    for (const key of schema.required ?? []) {
      if (!(key in object) && !(key in (schema.properties ?? {}))) errors.push({ path: `${path}.${key}`, message: '不能为空' })
    }
    if (schema.additionalProperties === false) {
      const extra = Object.keys(object).filter(key => !(key in (schema.properties ?? {})))
      if (extra.length) errors.push({ path, message: `不允许有额外的字段：${extra.join('、')}` })
    }
  }
  if (Array.isArray(value) && schema.items) {
    value.forEach((item, index) => { errors.push(...validate(schema.items!, item, `${path}[${index}]`)) })
  }
  return errors
}
