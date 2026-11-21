import type { ContentCard } from './world';
import { hexExperimentSite } from './experiment-panels.ts';

export const researchProjects: ContentCard[] = [
  {
    label: 'INTERACTIVE RESEARCH PLATFORM',
    title: hexExperimentSite.title,
    text: 'A browser-based testbed for metro planning, squad tactics, and problem fusion. Compare algorithms, inspect search spaces, and replay seeded experiments.',
    href: hexExperimentSite.url,
    linkText: 'Open the fusion demo',
    activity: {
      repository: hexExperimentSite.repository,
      commits: [
        {
          sha: 'd0ce90ba2a96a4aa1f502097e9a534b02f9e2e24',
          date: '2026-11-19T02:10:14Z',
          title: 'Publish rule fusion, scenario design, and trajectory replay',
        },
        {
          sha: 'ec5c02fd8bc548d72264f856d8dbdd47d1881b8c',
          date: '2026-11-18T09:57:50Z',
          title: 'Publish frozen difficulty targets and full-episode benchmark evidence',
        },
        {
          sha: '5b97132e8bef23a4579ca32e25705c1d610e3441',
          date: '2026-11-18T07:43:42Z',
          title: 'Add scenario difficulty assessment and coupled search diagnostics',
        },
        {
          sha: 'cbb9dc6d9d00ca71ebddb3c5cebb1df6e6430fcf',
          date: '2026-11-17T22:25:45Z',
          title: 'Add configurable metro and squad problem fusion',
        },
        {
          sha: '954f089c5534d3b2ac0e7cd6c3702853e3954b56',
          date: '2026-11-17T21:57:13Z',
          title: 'Publish HEX Research Games with GitHub Pages',
        },
      ],
    },
  },
];
