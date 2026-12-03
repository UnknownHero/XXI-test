import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { array, object, string, stdinJson } from '../lib/json.ts'

type Target = 'application' | 'agent' | 'knowledge'
const targets: Target[] = ['application', 'agent', 'knowledge']
const targetOf = (value: unknown): Target => {
  const target = targets.find((t) => t === value)
  if (!target) throw Error('Unknown Dockerfile target')
  return target
}
function imageTag(value: unknown, target: Target) {
  if (typeof value !== 'string' || !new RegExp(`^xxi-stand/${target}:[a-f0-9]{64}$`).test(value))
    throw Error(`Invalid image tag for ${target}`)
  return value
}
/** Release config uses only images built from the committed snapshot. Never build/pull on the guest. */
export function releaseCompose(input: unknown, tags: string[]) {
  if (tags.length !== targets.length)
    throw Error('Expected application, agent and knowledge image tags')
  const images = targets.map((target, i) => imageTag(tags[i], target))
  const config = object(input, 'compose'),
    services = object(config.services, 'services')
  const result = Object.fromEntries(
    Object.entries(services)
      .filter(([name]) => name !== 'checks')
      .map(([name, value]) => {
        const { build, ...service } = object(value, name)
        const target = targetOf(object(build, 'build').target)
        return [
          name,
          {
            ...service,
            image: images[targets.indexOf(target)],
            pull_policy: 'never',
            logging: service.logging ?? {
              driver: 'local',
              options: { 'max-size': '3m', 'max-file': '2' },
            },
          },
        ]
      }),
  )
  return { ...config, services: result }
}
/** Validate the normalized network boundary before switching the stand; return only checked tags. */
export function standImages(input: unknown): string[] {
  const config = object(input, 'compose'),
    services = object(config.services, 'services')
  if (config.name !== 'xxi' || !Object.hasOwn(services, 'web'))
    throw Error('Unexpected Compose project or missing web')
  const tags = new Set<string>()
  for (const [name, raw] of Object.entries(services)) {
    const s = object(raw, name),
      ports = array(s.ports ?? [], `${name}.ports`)
    if (name === 'web') {
      if (ports.length !== 1) throw Error('Expected one web port')
      const p = object(ports[0], 'web port')
      if (
        p.host_ip !== '127.0.0.1' ||
        p.target !== 3000 ||
        (p.published !== '4173' && p.published !== 4173) ||
        p.protocol !== 'tcp'
      )
        throw Error('Unexpected web port binding')
    } else if (ports.length) throw Error(`Unexpected published port: ${name}`)
    const target = name === 'agent' || name === 'knowledge' ? name : 'application'
    tags.add(imageTag(s.image, target))
  }
  return [...tags].sort()
}
/** OCI descriptors may be nested. Accept only SHA-256 filenames and visit shared manifests once. */
export function imageBlobs(layout: string): string[] {
  const read = (name: string) => object(JSON.parse(readFileSync(join(layout, name), 'utf8')), name)
  const root = read('index.json'),
    refs = array(root.manifests, 'manifests')
  if (root.schemaVersion !== 2 || !refs.length) throw Error('Invalid OCI index')
  for (const ref of refs)
    string(
      object(object(ref, 'manifest').annotations, 'annotations')['io.containerd.image.name'],
      'image name',
    )
  const visited = new Set<string>(),
    files = new Set<string>()
  function path(ref: unknown) {
    const digest = string(object(ref, 'descriptor').digest, 'digest')
    if (!/^sha256:[a-f0-9]{64}$/.test(digest)) throw Error('Invalid OCI digest')
    const file = 'blobs/sha256/' + digest.slice(7)
    files.add(file)
    return file
  }
  const todo = refs.map(path)
  while (todo.length) {
    const file = todo.pop()!
    if (visited.has(file)) continue
    visited.add(file)
    const manifest = read(file)
    if (manifest.manifests !== undefined)
      for (const m of array(manifest.manifests, 'manifests')) todo.push(path(m))
    else {
      path(manifest.config)
      for (const layer of array(manifest.layers, 'layers')) path(layer)
    }
  }
  return [...files].sort()
}
export function guestOutput(input: unknown, requireExited: boolean) {
  const r = object(input, 'guest result')
  if (r.exitcode !== 0 || (requireExited && r.exited !== 1))
    throw Error(
      'Stand command failed: ' +
        (typeof r['err-data'] === 'string' ? r['err-data'] : 'no exit confirmation'),
    )
  if (r['out-data'] === undefined && requireExited) return ''
  if (typeof r['out-data'] !== 'string') throw Error('Missing guest stdout')
  return r['out-data']
}
async function main([cmd, ...args]: string[]) {
  if (cmd === 'blobs' && args.length === 1) return imageBlobs(args[0]).join('\n')
  if (cmd === 'compose' && args.length === 3)
    return JSON.stringify(releaseCompose(await stdinJson(4 << 20), args), null, 2)
  if (!args.length)
    switch (cmd) {
      case 'guest':
      case 'identity':
        return guestOutput(await stdinJson(16 << 20), cmd === 'guest')
      case 'images':
        return standImages(await stdinJson(4 << 20)).join('\n')
      case 'pi-status':
        return 'Pi: ' + string(object(await stdinJson(16384), 'Pi status').state, 'state')
    }
  throw Error('Invalid release command or arguments')
}
if (import.meta.main) {
  try {
    console.log(await main(process.argv.slice(2)))
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Invalid release data')
    process.exitCode = 1
  }
}
