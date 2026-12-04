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
  /**
   * OSC type tags (without the leading comma). Decoded messages include this
   * so callers can tell an int32 1 from a float32 1.0, which matters when a
   * message is stored and replayed to another client.
   */
  types?: string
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

function resolveTypes(message: OscMessage): string {
  if (message.types === undefined) {
    return message.args.map(encodeTag).join('')
  }
  if (message.types.length !== message.args.length) {
    throw new Error(
      `OSC type string has ${message.types.length} tags for ${message.args.length} arguments`,
    )
  }
  for (const type of message.types) {
    if (type !== 'i' && type !== 'f' && type !== 's' && type !== 'b') {
      throw new Error(`Unsupported OSC type tag: ${type}`)
    }
  }
  return message.types
}

export function encodeMessage(
  message: OscMessage,
  options: { allowBareAddress?: boolean } = {},
): Uint8Array {
  if (!message.address.startsWith('/') && !options.allowBareAddress) {
    throw new Error(`OSC address must start with "/": ${message.address}`)
  }
  if (message.address.length === 0) {
    throw new Error('OSC address must not be empty')
  }

  const tags = resolveTypes(message)
  let size = stringSize(message.address) + stringSize(`,${tags}`)
  for (let index = 0; index < message.args.length; index += 1) {
    const arg = message.args[index]
    const type = tags[index]
    if (type === 's') {
      if (typeof arg !== 'string') {
        throw new Error(`OSC argument ${index} is tagged as a string`)
      }
      size += stringSize(arg)
    } else if (type === 'b') {
      if (!(arg instanceof Uint8Array)) {
        throw new Error(`OSC argument ${index} is tagged as a blob`)
      }
      size += 4 + align4(arg.length)
    } else {
      if (typeof arg !== 'number') {
        throw new Error(`OSC argument ${index} is tagged as a number`)
      }
      // The X32 uses NaN for unused FX parameters. Float arguments may carry
      // NaN or infinity; int32 is validated below.
      if (type === 'i' && !Number.isInteger(arg)) {
        throw new Error(`OSC argument ${index} is tagged as an integer`)
      }
      size += 4
    }
  }

  const buffer = new Uint8Array(size)
  const view = new DataView(buffer.buffer)

  let offset = writeCString(buffer, 0, message.address, view)
  offset = writeCString(buffer, offset, `,${tags}`, view)

  for (let index = 0; index < message.args.length; index += 1) {
    const arg = message.args[index]
    const type = tags[index]

    if (type === 's') {
      offset = writeCString(buffer, offset, arg as string, view)
    } else if (type === 'b') {
      const blob = arg as Uint8Array
      view.setInt32(offset, blob.length, false)
      buffer.set(blob, offset + 4)
      offset += 4 + align4(blob.length)
    } else if (type === 'i') {
      const value = arg as number
      if (
        !Number.isInteger(value) ||
        value < -2147483648 ||
        value > 2147483647
      ) {
        throw new Error(`int32 argument out of range: ${value}`)
      }
      view.setInt32(offset, value, false)
      offset += 4
    } else {
      view.setFloat32(offset, arg as number, false)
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

  // The X32 accepts commands without an OSC type tag string, and some
  // controllers send /xinfo and /xremote that way. A packet that ends at the
  // address (or only has padding after it) is an unambiguous no-argument
  // message; an untagged message with arguments stays an error.
  if (address.next >= data.length) {
    return { address: address.value, args: [], types: '' }
  }

  const tag = readCString(data, view, address.next)

  if (!tag.value.startsWith(',')) {
    if (tag.value === '') return { address: address.value, args: [], types: '' }
    throw new Error('OSC message is missing its type tag string')
  }

  const args: OscArgument[] = []
  const types = tag.value.slice(1)
  let offset = tag.next

  for (const type of types) {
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

  return { address: address.value, args, types }
}

function isBundle(data: Uint8Array): boolean {
  return decoder.decode(data.subarray(0, 7)) === '#bundle'
}

export interface OscBundle {
  timeTag: number
  messages: OscMessage[]
}

export function encodeBundle(messages: OscMessage[], timeTag = 0): Uint8Array {
  const encoded = messages.map((message) => encodeMessage(message))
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
