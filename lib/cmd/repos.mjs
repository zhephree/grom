import { getConfigPath } from '../config.mjs';
import { getMatchedRepos } from './shared.mjs';

export async function cmdRepos(flags) {
  const { config, matched, gaps, ignored, detailRepos } = await getMatchedRepos();
  if (flags.json) {
    console.log(JSON.stringify({ config, matched, gaps, ignored, detailRepos: detailRepos.map(r => r.fullName) }, null, 2));
  } else {
    console.log(`Detail repos: ${detailRepos.length}`);
    console.log(`Matched: ${matched.length}  Gaps: ${gaps.length}  Ignored local: ${ignored.length}\n`);
    for (const m of matched) {
      const d = config.repos?.[m.fullName]?.deploy;
      const dep = d ? `${d.type}${d.host ? ` host=${d.host}` : ''}${d.dir ? ` dir=${d.dir}` : ''}${d.cmd ? ` cmd=${d.cmd}` : ''}` : 'no deploy';
      const merge = config.repos?.[m.fullName]?.merge || 'squash (default)';
      console.log(`✔ ${m.fullName} → ${m.path} [${m.source}]  deploy: ${dep}  merge: ${merge}`);
    }
    if (gaps.length) {
      console.log(`\n✘ Missing local checkout:`);
      for (const g of gaps) console.log(`  - ${g.fullName}: ${g.reason} → set repos["${g.fullName}"].path`);
    }
    if (ignored.length) {
      console.log(`\nIgnored (local origin not in Detail scope):`);
      for (const ig of ignored.slice(0, 10)) console.log(`  - ${ig.path} → ${ig.fullName || ig.origin}`);
      if (ignored.length > 10) console.log(`  ... and ${ignored.length - 10} more`);
    }
    console.log(`\nConfig: ${getConfigPath()}`);
  }
}
