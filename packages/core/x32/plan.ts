import { pad2 } from './util.ts'

/**
 * Every parameter the graph needs, in one flat list. The X32 has no "dump all"
 * command, so each path is queried individually.
 */
export function planAddresses(): string[] {
  const addresses = new Set<string>()

  for (let ch = 1; ch <= 32; ch += 1) {
    const base = `/ch/${pad2(ch)}`
    for (const path of [
      `${base}/config/name`,
      `${base}/config/color`,
      `${base}/config/source`,
      `${base}/mix/fader`,
      `${base}/mix/on`,
      `${base}/mix/st`,
      `${base}/mix/mono`,
      `${base}/mix/mlevel`,
      `${base}/mix/pan`,
      `${base}/insert/on`,
      `${base}/insert/sel`,
      `${base}/insert/pos`,
      `${base}/grp/dca`,
    ]) {
      addresses.add(path)
    }
    for (let bus = 1; bus <= 16; bus += 1) {
      addresses.add(`${base}/mix/${pad2(bus)}/level`)
      addresses.add(`${base}/mix/${pad2(bus)}/on`)
    }
  }

  for (let aux = 1; aux <= 8; aux += 1) {
    const base = `/auxin/${pad2(aux)}`
    for (const path of [
      `${base}/config/name`,
      `${base}/config/color`,
      `${base}/mix/fader`,
      `${base}/mix/on`,
      `${base}/mix/st`,
      `${base}/mix/mono`,
      `${base}/mix/mlevel`,
      `${base}/mix/pan`,
    ]) {
      addresses.add(path)
    }
    for (let bus = 1; bus <= 16; bus += 1) {
      addresses.add(`${base}/mix/${pad2(bus)}/level`)
      addresses.add(`${base}/mix/${pad2(bus)}/on`)
    }
  }

  for (let bus = 1; bus <= 16; bus += 1) {
    const base = `/bus/${pad2(bus)}`
    for (const path of [
      `${base}/config/name`,
      `${base}/config/color`,
      `${base}/mix/fader`,
      `${base}/mix/on`,
      `${base}/mix/st`,
      `${base}/mix/mono`,
      `${base}/mix/mlevel`,
      `${base}/mix/pan`,
      `${base}/insert/on`,
      `${base}/insert/sel`,
      `${base}/insert/pos`,
      `${base}/grp/dca`,
    ]) {
      addresses.add(path)
    }
    for (let matrix = 1; matrix <= 6; matrix += 1) {
      addresses.add(`${base}/mix/${pad2(matrix)}/level`)
      addresses.add(`${base}/mix/${pad2(matrix)}/on`)
    }
  }

  for (let matrix = 1; matrix <= 6; matrix += 1) {
    const base = `/mtx/${pad2(matrix)}`
    for (const path of [
      `${base}/config/name`,
      `${base}/config/color`,
      `${base}/mix/fader`,
      `${base}/mix/on`,
      `${base}/insert/on`,
      `${base}/insert/sel`,
      `${base}/insert/pos`,
    ]) {
      addresses.add(path)
    }
  }

  for (const main of ['st', 'm']) {
    const base = `/main/${main}`
    for (const path of [
      `${base}/config/name`,
      `${base}/mix/fader`,
      `${base}/mix/on`,
      `${base}/mix/pan`,
      `${base}/insert/on`,
      `${base}/insert/sel`,
      `${base}/insert/pos`,
    ]) {
      addresses.add(path)
    }
  }

  for (let matrix = 1; matrix <= 6; matrix += 1) {
    addresses.add(`/main/st/mix/${pad2(matrix)}/level`)
    addresses.add(`/main/st/mix/${pad2(matrix)}/on`)
    addresses.add(`/main/m/mix/${pad2(matrix)}/level`)
    addresses.add(`/main/m/mix/${pad2(matrix)}/on`)
  }

  for (let fx = 1; fx <= 8; fx += 1) {
    addresses.add(`/fx/${pad2(fx)}/type`)
  }

  for (let dca = 1; dca <= 8; dca += 1) {
    const base = `/dca/${dca}`
    addresses.add(`${base}/config/name`)
    addresses.add(`${base}/config/color`)
    addresses.add(`${base}/fader`)
    addresses.add(`${base}/on`)
  }

  for (let out = 1; out <= 16; out += 1) {
    addresses.add(`/outputs/main/${pad2(out)}/src`)
  }

  for (let pair = 1; pair <= 32; pair += 2) {
    addresses.add(`/config/chlink/${pair}-${pair + 1}`)
  }
  for (let pair = 1; pair <= 16; pair += 2) {
    addresses.add(`/config/buslink/${pair}-${pair + 1}`)
  }
  for (let pair = 1; pair <= 6; pair += 2) {
    addresses.add(`/config/mtxlink/${pair}-${pair + 1}`)
  }
  for (let pair = 1; pair <= 8; pair += 2) {
    addresses.add(`/config/auxlink/${pair}-${pair + 1}`)
  }

  for (const path of [
    '/config/mono/mode',
    '/config/routing/routswitch',
    '/config/routing/IN/1-8',
    '/config/routing/IN/9-16',
    '/config/routing/IN/17-24',
    '/config/routing/IN/25-32',
    '/config/routing/IN/AUX',
  ]) {
    addresses.add(path)
  }

  for (let input = 1; input <= 32; input += 1) {
    addresses.add(`/config/userrout/in/${pad2(input)}`)
  }

  for (const path of [
    '/-stat/aes50/state',
    '/-stat/aes50/A',
    '/-stat/aes50/B',
  ]) {
    addresses.add(path)
  }

  return [...addresses]
}
