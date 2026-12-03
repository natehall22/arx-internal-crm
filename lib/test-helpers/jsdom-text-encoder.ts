// jsdom has no TextEncoder/TextDecoder; some app modules need them at import time. Import this FIRST in a jsdom test.
import { TextDecoder, TextEncoder } from 'util'

Object.assign(globalThis, { TextEncoder, TextDecoder })
