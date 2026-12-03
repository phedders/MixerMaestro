/**
 * Minimal OSC 1.0 codec.
 *
 * Only what the X32 uses is supported: messages with string, int32, float32
 * and blob arguments, plus bundles. Numbers that are whole values are encoded
 * as int32, everything else as float32.
 *
 * Reference: https://opensoundcontrol.stanford.edu/spec-1_0.html
 */

export type OscArgument = string | number | Uint8Array

export interface OscMessage {
  address: string
  args: OscArgument[]
}

const encoder = new TextEncoder()
const decoder = new TextDecoder()

/** Round up to the next multiple of 4. */
function align4(value: number): number {
  return (value + 3) & ~3
}

function stringSize(value: string): number {
  return align4(encoder.encode(value).length + 1)
}

function encodeTag(arg: OscArgument): string {
  if (typeof arg === 'string') return 's'
  if (arg instanceof Uint8Array) return 'b'
  return Number.isInteger(arg) ? 'i' : 'f'
}

function writeCString(
  buffer: Uint8Array,
  offset: number,
  value: string,
  view: DataView,
): number {
  const bytes = encoder.encode(value)
  buffer.set(bytes, offset)
  view.setUint8(offset + bytes.length, 0)
  return offset + align4(bytes.length + 1)
}

export function encodeMessage(message: OscMessage): Uint8Array {
  if (!message.address.startsWith('/')) {
    throw new Error(`OSC address must start with "/": ${message.address}`)
  }

  const tags = message.args.map(encodeTag).join('')
  let size = stringSize(message.address) + stringSize(`,${tags}`)
  for (const arg of message.args) {
    if (typeof arg === 'string') size += stringSize(arg)
    else if (arg instanceof Uint8Array) size += 4 + align4(arg.length)
    else size += 4
  }

  const buffer = new Uint8Array(size)
  const view = new DataView(buffer.buffer)

  let offset = writeCString(buffer, 0, message.address, view)
  offset = writeCString(buffer, offset, `,${tags}`, view)

  for (const arg of message.args) {
    if (typeof arg === 'string') {
      offset = writeCString(buffer, offset, arg, view)
    } else if (arg instanceof Uint8Array) {
      view.setInt32(offset, arg.length, false)
      buffer.set(arg, offset + 4)
      offset += 4 + align4(arg.length)
    } else if (Number.isInteger(arg)) {
      if (arg < -2147483648 || arg > 2147483647) {
        throw new Error(`int32 argument out of range: ${arg}`)
      }
      view.setInt32(offset, arg, false)
      offset += 4
    } else {
      view.setFloat32(offset, arg, false)
      offset += 4
    }
  }

  return buffer
}

function readCString(
  buffer: Uint8Array,
  view: DataView,
  offset: number,
): { value: string; next: number } {
  let end = offset
  while (end < buffer.length && view.getUint8(end) !== 0) end += 1
  if (end >= buffer.length) {
    throw new Error('OSC string is not null-terminated')
  }
  const value = decoder.decode(buffer.subarray(offset, end))
  return { value, next: offset + align4(end - offset + 1) }
}

export function decodeMessage(data: Uint8Array): OscMessage {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  const address = readCString(data, view, 0)
  const tag = readCString(data, view, address.next)

  if (!tag.value.startsWith(',')) {
    throw new Error('OSC message is missing its type tag string')
  }

  const args: OscArgument[] = []
  let offset = tag.next

  for (const type of tag.value.slice(1)) {
    if (type === 'i') {
      args.push(view.getInt32(offset, false))
      offset += 4
    } else if (type === 'f') {
      args.push(view.getFloat32(offset, false))
      offset += 4
    } else if (type === 's') {
      const str = readCString(data, view, offset)
      args.push(str.value)
      offset = str.next
    } else if (type === 'b') {
      const length = view.getInt32(offset, false)
      args.push(data.slice(offset + 4, offset + 4 + length))
      offset += 4 + align4(length)
    } else {
      throw new Error(`Unsupported OSC type tag: ${type}`)
    }
  }

  return { address: address.value, args }
}

function isBundle(data: Uint8Array): boolean {
  return decoder.decode(data.subarray(0, 7)) === '#bundle'
}

export interface OscBundle {
  timeTag: number
  messages: OscMessage[]
}

export function encodeBundle(messages: OscMessage[], timeTag = 0): Uint8Array {
  const encoded = messages.map(encodeMessage)
  const size =
    16 + encoded.reduce((total, msg) => total + 4 + align4(msg.length), 0)

  const buffer = new Uint8Array(size)
  const view = new DataView(buffer.buffer)

  buffer.set(encoder.encode('#bundle'), 0)
  // 16-bit seconds + 32-bit fraction; 0 means "immediately".
  const seconds = Math.floor(timeTag)
  const fraction = Math.min(
    0xffffffff,
    Math.round((timeTag - seconds) * 0x100000000),
  )
  view.setUint32(8, seconds, false)
  view.setUint32(12, fraction, false)

  let offset = 16
  for (const msg of encoded) {
    view.setInt32(offset, msg.length, false)
    buffer.set(msg, offset + 4)
    offset += 4 + align4(msg.length)
  }

  return buffer
}

export function decodePacket(data: Uint8Array): OscMessage[] {
  if (!isBundle(data)) return [decodeMessage(data)]

  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  const messages: OscMessage[] = []
  let offset = 16

  while (offset < data.length) {
    const length = view.getInt32(offset, false)
    if (length < 0 || offset + 4 + length > data.length) {
      throw new Error('OSC bundle element has an invalid length')
    }
    messages.push(...decodePacket(data.slice(offset + 4, offset + 4 + length)))
    offset += 4 + align4(length)
  }

  return messages
}

export function decodeBundle(data: Uint8Array): OscBundle {
  if (!isBundle(data)) {
    return { timeTag: 0, messages: [decodeMessage(data)] }
  }

  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  const seconds = view.getUint32(8, false)
  const fraction = view.getUint32(12, false)

  return {
    timeTag: seconds + fraction / 0x100000000,
    messages: decodePacket(data),
  }
}
