import {cpSync, existsSync, readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import path from 'node:path';

// Keep npm's installed layout: different parents may require different versions.
export function copyRuntimeDependencies({projectRoot, target, dependencies}) {
  const modulesRoot = path.resolve(projectRoot, 'node_modules');
  const copied = new Set();
  const withinModules = directory => directory.startsWith(modulesRoot + path.sep);
  function copy(name, issuer, optional = false) {
    // Trailing slash also searches packages named like builtins (string_decoder).
    const locations = createRequire(issuer).resolve.paths(name + '/') || [];
    const source = locations.map(location => path.resolve(location, name))
      .find(directory => withinModules(directory) && existsSync(path.join(directory, 'package.json')));
    if (!source) {
      if (optional) return;
      throw new Error(`Missing runtime dependency ${name} required by ${path.relative(projectRoot, issuer)}`);
    }
    if (copied.has(source)) return;
    const meta = JSON.parse(readFileSync(path.join(source, 'package.json'), 'utf8'));
    cpSync(source, path.join(target, 'node_modules', path.relative(modulesRoot, source)), {recursive:true});
    copied.add(source);
    for (const dependency of Object.keys(meta.dependencies || {})) {
      copy(dependency, path.join(source, 'package.json'), dependency in (meta.optionalDependencies || {}));
    }
    for (const dependency of Object.keys(meta.optionalDependencies || {})) copy(dependency, path.join(source, 'package.json'), true);
  }
  for (const name of dependencies) copy(name, path.resolve(projectRoot, 'package.json'));
  return copied.size;
}
