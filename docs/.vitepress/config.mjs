import { defineConfig } from 'vitepress'

// Deployed to GitHub Pages at https://plica-app.github.io/cohorte/
// by .github/workflows/docs.yml — `base` must match the repo name.
export default defineConfig({
  // Design notes are for contributors, read on GitHub — not pages of the site.
  srcExclude: ['design/**'],
  title: 'Cohorte',
  description:
    'Multi-agent development pipeline for Claude Code — a product owner writes tickets in plain language, a developer hands them to an orchestrator or drives them step by step.',
  base: '/cohorte/',
  lastUpdated: true,
  head: [['link', { rel: 'icon', type: 'image/png', href: '/cohorte/favicon-32.png' }]],

  themeConfig: {
    logo: '/cohorte-mark.svg',

    nav: [
      { text: 'Guide', link: '/guide/why-cohorte' },
      { text: 'Reference', link: '/reference/commands' },
      {
        text: 'Changelog',
        link: 'https://github.com/plica-app/cohorte/blob/main/CHANGELOG.md',
      },
    ],

    sidebar: {
      '/guide/': [
        {
          text: 'Introduction',
          items: [
            { text: 'Why not just ask your agent?', link: '/guide/why-cohorte' },
            { text: 'What is Cohorte?', link: '/guide/what-is-cohorte' },
            { text: 'Getting started', link: '/guide/getting-started' },
          ],
        },
        {
          text: 'Using the pipeline',
          items: [
            { text: 'The company flow', link: '/guide/company-flow' },
            { text: 'Where a feature starts', link: '/guide/where-to-start' },
            { text: 'The feature cycle', link: '/guide/feature-cycle' },
            { text: 'Workflows (multi-agent runs)', link: '/guide/workflows' },
            { text: 'Token economy', link: '/guide/token-economy' },
            { text: 'Parallel features', link: '/guide/parallel-features' },
          ],
        },
        {
          text: 'Capabilities',
          items: [
            { text: 'Design system', link: '/guide/design-system' },
            { text: 'Kanban mirror', link: '/guide/kanban' },
          ],
        },
      ],
      '/reference/': [
        {
          text: 'Reference',
          items: [
            { text: 'Commands', link: '/reference/commands' },
            { text: 'Agents', link: '/reference/agents' },
            { text: 'The profile (PIPELINE.md)', link: '/reference/profile' },
            { text: 'Gate & permissions', link: '/reference/gate' },
            { text: 'Shipped scripts', link: '/reference/scripts' },
            { text: 'JSON outputs (the CLI contract)', link: '/reference/json' },
            { text: 'Tickets — the canonical format', link: '/reference/tickets' },
            { text: 'Installers & updates', link: '/reference/installers' },
            { text: 'Troubleshooting', link: '/reference/troubleshooting' },
          ],
        },
      ],
    },

    socialLinks: [{ icon: 'github', link: 'https://github.com/plica-app/cohorte' }],

    search: { provider: 'local' },

    outline: { level: [2, 3] },

    footer: {
      message: 'Released under the AGPL-3.0 license.',
    },

    editLink: {
      pattern: 'https://github.com/plica-app/cohorte/edit/main/docs/:path',
      text: 'Edit this page on GitHub',
    },
  },
})
