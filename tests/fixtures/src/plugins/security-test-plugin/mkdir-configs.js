import { promises as fs } from 'node:fs';

import '../../../../../src/core/security-hardening.js';

await fs.mkdir('configs', { recursive: true });

