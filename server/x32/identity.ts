import type { OscArgument } from '../../shared/osc.ts'

export interface ConsoleIdentity {
  name: string
  model: string
  firmware: string
}

/**
 * X32/M32 `/xinfo` replies with [ip, console name, model, firmware].
 * Wing variants may differ, so fall back to matching known patterns.
 */
export function parseIdentity(args: OscArgument[]): ConsoleIdentity {
  const strings = args.filter((arg): arg is string => typeof arg === 'string')
  const isIp = (value: string) => /^\d{1,3}(\.\d{1,3}){3}$/.test(value)
  const isFirmware = (value: string) =>
    /^\d+\.\d+$/.test(value) && !isIp(value)

  if (strings.length >= 4 && isIp(strings[0])) {
    return {
      name: strings[1] || strings[2],
      model: strings[2] || 'X32',
      firmware: isFirmware(strings[3]) ? strings[3] : '',
    }
  }

  const firmware = strings.find(isFirmware) ?? ''
  const models =
    /^(x32|x32rack|x32c|x32producer|m32|m32r|m32c|wing|wingrack|wingcompact)$/i
  const model =
    strings.find((value) => models.test(value)) ??
    strings.find((value) => /^(x32|m32|wing)/i.test(value)) ??
    'X32'
  const name =
    strings.find(
      (value) =>
        value !== model && value !== firmware && !isIp(value) && value !== '',
    ) ?? model

  return { name, model, firmware }
}
