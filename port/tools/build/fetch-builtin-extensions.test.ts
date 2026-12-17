import { expect, test } from 'bun:test';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const skip = ['bash', 'jq', 'zip', 'unzip'].some(tool => !Bun.which(tool));

test.skipIf(skip)('the same built-in version is fetched again when its requested target changes', async () => {
	const root = mkdtempSync(join(tmpdir(), 'rscode-builtins-'));
	try {
		const bin = join(root, 'bin');
		const build = join(root, 'port/tools/build');
		const lib = join(root, 'port/tools/lib');
		const upstream = join(root, 'upstream');
		const output = join(root, 'built-in extensions');
		const fixture = join(root, 'fixture');
		for (const dir of [bin, build, lib, upstream, join(fixture, 'extension')]) mkdirSync(dir, { recursive: true });
		copyFileSync(join(import.meta.dir, 'fetch-builtin-extensions'), join(build, 'fetch-builtin-extensions'));
		copyFileSync(join(import.meta.dir, '../lib/vscode-src.sh'), join(lib, 'vscode-src.sh'));
		writeFileSync(join(upstream, 'product.json'), JSON.stringify({
			builtInExtensions: [{ name: 'example.universal', version: '1.0.0' }],
		}));
		writeFileSync(join(root, 'port/product.json'), JSON.stringify({
			portBuiltInExtensions: [{ name: 'example.toml', version: '1.0.0', activationEvents: ['onLanguage:toml'] }],
		}));
		writeFileSync(join(fixture, 'extension/package.json'), '{"name":"toml","version":"1.0.0"}');

		// Different VSIXs at the same version, served by a stub of the Open VSX download API.
		const targets = ['linux-x64', 'linux-arm64'];
		for (const target of [...targets, 'universal']) {
			writeFileSync(join(fixture, 'extension/server'), target);
			if (target === 'universal') {
				writeFileSync(join(fixture, 'extension/package.json'), '{"name":"universal","version":"1.0.0"}');
			}
			const zip = Bun.spawnSync(['zip', '-q', '-r', join(fixture, target + '.vsix'), 'extension'], { cwd: fixture });
			expect(zip.exitCode).toBe(0);
		}
		writeFileSync(join(fixture, 'toml.json'), JSON.stringify({ downloads: Object.fromEntries(targets.map(target => [
			target, 'https://open-vsx.org/test/' + target + '.vsix',
		])) }));
		writeFileSync(join(fixture, 'universal.json'), '{"downloads":{"universal":"https://open-vsx.org/test/universal.vsix"}}');
		writeFileSync(join(bin, 'curl'), [
			'#!/bin/sh',
			'printf "%s\\n" "$*" >>"$FIXTURE/requests"',
			'case "$*" in',
			'  *api/example/toml/1.0.0) cat "$FIXTURE/toml.json" ;;',
			'  *api/example/universal/1.0.0) cat "$FIXTURE/universal.json" ;;',
			'  *linux-arm64.vsix) [ "$FAIL_ARM64" != 1 ] || exit 22; cp "$FIXTURE/linux-arm64.vsix" "$3" ;;',
			'  *-o*) cp "$FIXTURE/$(basename "$4")" "$3" ;;',
			'  *) exit 1 ;;',
			'esac',
		].join('\n'), { mode: 0o755 });

		const fetch = (target: string, folder = output, failArm64 = false) => {
			const result = Bun.spawnSync(['bash', join(build, 'fetch-builtin-extensions'), folder, target], {
				env: { ...process.env, PATH: bin + ':' + process.env.PATH, VSCODE_SRC: upstream, FIXTURE: fixture,
					TMPDIR: root, FAIL_ARM64: failArm64 ? '1' : '0' },
			});
			expect(result.stderr.toString()).toBe('');
			expect(result.exitCode).toBe(failArm64 ? 22 : 0);
		};
		const requests = () => readFileSync(join(fixture, 'requests'), 'utf8');
		const server = (folder = output) => readFileSync(join(folder, 'example.toml/server'), 'utf8');

		fetch('linux-x64');
		expect(server()).toBe('linux-x64');
		const first = requests();
		fetch('linux-x64');
		expect(requests()).toBe(first);
		fetch('linux-arm64', output, true);
		expect(server()).toBe('linux-x64');
		const failed = requests();
		fetch('linux-x64');
		expect(requests()).toBe(failed);
		fetch('linux-arm64');
		expect(server()).toBe('linux-arm64');
		expect(requests()).toContain('linux-arm64.vsix');
		expect(requests().match(/universal\.vsix/g)).toHaveLength(1);
		const switched = requests();
		fetch('linux-arm64');
		expect(requests()).toBe(switched);
		expect(await Bun.file(join(output, 'example.toml/package.json')).json()).toMatchObject({
			version: '1.0.0', activationEvents: ['onLanguage:toml'],
		});
		const legacy = join(root, 'legacy');
		mkdirSync(join(legacy, 'example.toml'), { recursive: true });
		writeFileSync(join(legacy, 'example.toml/package.json'), '{"name":"toml","version":"1.0.0"}');
		writeFileSync(join(legacy, 'example.toml/server'), 'linux-x64');
		fetch('linux-arm64', legacy);
		expect(server(legacy)).toBe('linux-arm64');
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});
