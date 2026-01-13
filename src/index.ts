#!/usr/bin/env node
/**
 * myprojectstats - npm & GitHub stats for your projects
 *
 * CLI Usage:
 *   myprojectstats                              # Use projects from stats.config.json
 *   myprojectstats lodash axios react           # Specify npm packages
 *   myprojectstats --json                       # Output as JSON (for API usage)
 *   myprojectstats --github owner/repo1 owner/repo2
 *
 * API Usage:
 *   import { getStats } from 'myprojectstats';
 *   const stats = await getStats([{ npm: 'lodash', github: 'lodash/lodash' }]);
 */

import { readFileSync, existsSync, writeFileSync } from 'fs';
import { join } from 'path';

// ============================================================================
// TYPES
// ============================================================================

export interface ProjectConfig {
  npm?: string;
  github?: string;
  name?: string;
}

export interface NpmStats {
  name: string;
  version: string;
  description: string;
  downloads: {
    lastDay: number;
    lastWeek: number;
    lastMonth: number;
  };
  publishedAt: string;
  maintainers: string[];
  dependencies: number;
}

export interface GitHubStats {
  stars: number;
  forks: number;
  openIssues: number;
  closedIssues: number;
  openPRs: number;
  closedPRs: number;
  watchers: number;
  license: string;
  defaultBranch: string;
  createdAt: string;
  updatedAt: string;
  language: string;
  topics: string[];
  description: string;
}

export interface ProjectStats {
  name: string;
  npm: NpmStats | null;
  github: GitHubStats | null;
}

export interface StatsResult {
  projects: ProjectStats[];
  totals: {
    downloads: { daily: number; weekly: number; monthly: number };
    stars: number;
    forks: number;
    issues: { open: number; closed: number };
    prs: { open: number; closed: number };
  };
  generatedAt: string;
}

// ============================================================================
// INTERNALS
// ============================================================================

const CONFIG_FILE = 'myprojectstats.config.json';
const USER_AGENT = 'myprojectstats';

async function fetchJson(url: string): Promise<any> {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}: ${response.statusText}`);
  }
  return response.json();
}

async function getNpmStats(packageName: string): Promise<NpmStats | null> {
  try {
    const registry = await fetchJson(`https://registry.npmjs.org/${packageName}`);
    const latest = registry['dist-tags']?.latest;
    const latestVersion = registry.versions?.[latest];

    const [daily, weekly, monthly] = await Promise.all([
      fetchJson(`https://api.npmjs.org/downloads/point/last-day/${packageName}`).catch(() => ({ downloads: 0 })),
      fetchJson(`https://api.npmjs.org/downloads/point/last-week/${packageName}`).catch(() => ({ downloads: 0 })),
      fetchJson(`https://api.npmjs.org/downloads/point/last-month/${packageName}`).catch(() => ({ downloads: 0 })),
    ]);

    return {
      name: registry.name,
      version: latest || 'unknown',
      description: registry.description || '',
      downloads: {
        lastDay: daily.downloads || 0,
        lastWeek: weekly.downloads || 0,
        lastMonth: monthly.downloads || 0,
      },
      publishedAt: registry.time?.[latest] || '',
      maintainers: registry.maintainers?.map((m: any) => m.name) || [],
      dependencies: Object.keys(latestVersion?.dependencies || {}).length,
    };
  } catch {
    return null;
  }
}

async function getGitHubStats(repo: string): Promise<GitHubStats | null> {
  try {
    const headers: Record<string, string> = {
      'Accept': 'application/vnd.github.v3+json',
      'User-Agent': USER_AGENT,
    };

    // Use GITHUB_TOKEN if available for higher rate limits
    const token = process.env.GITHUB_TOKEN;
    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }

    // Fetch repo info
    const repoResponse = await fetch(`https://api.github.com/repos/${repo}`, { headers });
    if (!repoResponse.ok) {
      throw new Error(`GitHub API error: ${repoResponse.status}`);
    }
    const data = await repoResponse.json();

    // Use GitHub search API to get accurate issue/PR counts
    const searchCount = async (query: string): Promise<number> => {
      try {
        const response = await fetch(
          `https://api.github.com/search/issues?q=${encodeURIComponent(query)}&per_page=1`,
          { headers }
        );
        if (response.ok) {
          const result = await response.json();
          return result.total_count || 0;
        }
      } catch {}
      return 0;
    };

    // Fetch all counts in parallel
    const [openIssues, closedIssues, openPRs, closedPRs] = await Promise.all([
      searchCount(`repo:${repo} is:issue is:open`),
      searchCount(`repo:${repo} is:issue is:closed`),
      searchCount(`repo:${repo} is:pr is:open`),
      searchCount(`repo:${repo} is:pr is:closed`),
    ]);

    return {
      stars: data.stargazers_count || 0,
      forks: data.forks_count || 0,
      openIssues,
      closedIssues,
      openPRs,
      closedPRs,
      watchers: data.subscribers_count || 0,
      license: data.license?.name || 'None',
      defaultBranch: data.default_branch || 'main',
      createdAt: data.created_at || '',
      updatedAt: data.updated_at || '',
      language: data.language || 'Unknown',
      topics: data.topics || [],
      description: data.description || '',
    };
  } catch (error) {
    return null;
  }
}

function formatNumber(num: number): string {
  if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(1)}M`;
  if (num >= 1_000) return `${(num / 1_000).toFixed(1)}K`;
  return num.toLocaleString();
}

function formatDate(dateStr: string): string {
  if (!dateStr) return 'N/A';
  const date = new Date(dateStr);
  return date.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
}

function pad(str: string, len: number, align: 'left' | 'right' | 'center' = 'left'): string {
  const s = str.slice(0, len);
  const padding = len - s.length;
  if (align === 'right') return ' '.repeat(padding) + s;
  if (align === 'center') return ' '.repeat(Math.floor(padding / 2)) + s + ' '.repeat(Math.ceil(padding / 2));
  return s + ' '.repeat(padding);
}

function printTable(headers: string[], rows: string[][], colWidths: number[]) {
  const border = '─';

  // Top border
  console.log('┌' + colWidths.map(w => border.repeat(w + 2)).join('┬') + '┐');

  // Header
  console.log(
    '│ ' +
      headers.map((h, i) => pad(h, colWidths[i], 'center')).join(' │ ') +
      ' │'
  );

  // Header separator
  console.log('├' + colWidths.map(w => border.repeat(w + 2)).join('┼') + '┤');

  // Data rows
  for (const row of rows) {
    console.log(
      '│ ' +
        row.map((cell, i) => pad(cell, colWidths[i], i === 0 ? 'left' : 'right')).join(' │ ') +
        ' │'
    );
  }

  // Bottom border
  console.log('└' + colWidths.map(w => border.repeat(w + 2)).join('┴') + '┘');
}

function loadConfig(): ProjectConfig[] {
  const configPath = join(process.cwd(), CONFIG_FILE);
  if (existsSync(configPath)) {
    try {
      return JSON.parse(readFileSync(configPath, 'utf-8')).projects || [];
    } catch {
      return [];
    }
  }
  return [];
}

function createDefaultConfig() {
  const configPath = join(process.cwd(), CONFIG_FILE);
  const defaultConfig = {
    projects: [
      { name: 'Example Package', npm: 'lodash', github: 'lodash/lodash' },
    ],
  };
  writeFileSync(configPath, JSON.stringify(defaultConfig, null, 2));
  console.log(`Created ${CONFIG_FILE} - edit it to add your projects.`);
}

async function fetchProjectStats(config: ProjectConfig): Promise<ProjectStats> {
  const [npm, github] = await Promise.all([
    config.npm ? getNpmStats(config.npm) : Promise.resolve(null),
    config.github ? getGitHubStats(config.github) : Promise.resolve(null),
  ]);

  return {
    name: config.name || config.npm || config.github || 'Unknown',
    npm,
    github,
  };
}

function printDetailedStats(stats: ProjectStats[]) {
  for (const project of stats) {
    console.log();
    console.log('═'.repeat(60));
    console.log(`  📦 ${project.name}`);
    console.log('═'.repeat(60));

    if (project.npm) {
      console.log();
      console.log('  npm Registry');
      console.log('  ' + '─'.repeat(40));
      console.log(`    Version:          ${project.npm.version}`);
      console.log(`    Downloads/week:   ${formatNumber(project.npm.downloads.lastWeek)}`);
      console.log(`    Downloads/day:    ${formatNumber(project.npm.downloads.lastDay)}`);
      console.log(`    Downloads/month:  ${formatNumber(project.npm.downloads.lastMonth)}`);
      console.log(`    Dependencies:     ${project.npm.dependencies}`);
      console.log(`    Published:        ${formatDate(project.npm.publishedAt)}`);
    }

    if (project.github) {
      console.log();
      console.log('  GitHub');
      console.log('  ' + '─'.repeat(40));
      console.log(`    Stars:            ${formatNumber(project.github.stars)}`);
      console.log(`    Forks:            ${formatNumber(project.github.forks)}`);
      console.log(`    Watchers:         ${formatNumber(project.github.watchers)}`);
      console.log(`    Issues (open):    ${project.github.openIssues}`);
      console.log(`    Issues (closed):  ${project.github.closedIssues}`);
      console.log(`    PRs (open):       ${project.github.openPRs}`);
      console.log(`    PRs (closed):     ${project.github.closedPRs}`);
      console.log(`    License:          ${project.github.license}`);
      console.log(`    Language:         ${project.github.language}`);
      console.log(`    Last Updated:     ${formatDate(project.github.updatedAt)}`);
    }

    if (!project.npm && !project.github) {
      console.log('  ⚠️  No data available');
    }
  }
}

function printSummaryTable(stats: ProjectStats[]) {
  console.log();

  // npm Downloads table
  console.log('  📦 npm Downloads');
  console.log();
  const npmHeaders = ['Project', 'Version', 'Daily', 'Weekly', 'Monthly'];
  const npmWidths = [14, 10, 10, 10, 12];
  const npmRows = stats.map(s => [
    s.name.slice(0, 14),
    s.npm?.version || '-',
    s.npm ? formatNumber(s.npm.downloads.lastDay) : '-',
    s.npm ? formatNumber(s.npm.downloads.lastWeek) : '-',
    s.npm ? formatNumber(s.npm.downloads.lastMonth) : '-',
  ]);
  printTable(npmHeaders, npmRows, npmWidths);

  console.log();

  // GitHub stats table
  console.log('  🐙 GitHub');
  console.log();
  const ghHeaders = ['Project', 'Stars', 'Forks', 'Open Iss', 'Closed Iss', 'Open PRs', 'Closed PRs'];
  const ghWidths = [14, 8, 8, 10, 12, 10, 12];
  const ghRows = stats.map(s => [
    s.name.slice(0, 14),
    s.github ? formatNumber(s.github.stars) : '-',
    s.github ? formatNumber(s.github.forks) : '-',
    s.github ? s.github.openIssues.toString() : '-',
    s.github ? s.github.closedIssues.toString() : '-',
    s.github ? s.github.openPRs.toString() : '-',
    s.github ? s.github.closedPRs.toString() : '-',
  ]);
  printTable(ghHeaders, ghRows, ghWidths);

  // Totals
  console.log();
  console.log('  📈 Totals');
  console.log('  ' + '─'.repeat(50));

  const totalDailyDownloads = stats.reduce((sum, s) => sum + (s.npm?.downloads.lastDay || 0), 0);
  const totalWeeklyDownloads = stats.reduce((sum, s) => sum + (s.npm?.downloads.lastWeek || 0), 0);
  const totalMonthlyDownloads = stats.reduce((sum, s) => sum + (s.npm?.downloads.lastMonth || 0), 0);
  const totalStars = stats.reduce((sum, s) => sum + (s.github?.stars || 0), 0);
  const totalForks = stats.reduce((sum, s) => sum + (s.github?.forks || 0), 0);
  const totalOpenIssues = stats.reduce((sum, s) => sum + (s.github?.openIssues || 0), 0);
  const totalClosedIssues = stats.reduce((sum, s) => sum + (s.github?.closedIssues || 0), 0);
  const totalOpenPRs = stats.reduce((sum, s) => sum + (s.github?.openPRs || 0), 0);
  const totalClosedPRs = stats.reduce((sum, s) => sum + (s.github?.closedPRs || 0), 0);

  console.log(`    Downloads:    ${formatNumber(totalDailyDownloads)}/day | ${formatNumber(totalWeeklyDownloads)}/week | ${formatNumber(totalMonthlyDownloads)}/month`);
  console.log(`    Stars:        ${formatNumber(totalStars)}`);
  console.log(`    Forks:        ${formatNumber(totalForks)}`);
  console.log(`    Issues:       ${totalOpenIssues} open / ${totalClosedIssues} closed`);
  console.log(`    PRs:          ${totalOpenPRs} open / ${totalClosedPRs} closed`);
}

// ============================================================================
// API EXPORTS
// ============================================================================

/**
 * Fetch stats for multiple projects
 * @param projects - Array of project configs with npm/github identifiers
 * @returns Array of project stats with npm and GitHub data
 */
export async function getStats(projects: ProjectConfig[]): Promise<ProjectStats[]> {
  return Promise.all(projects.map(fetchProjectStats));
}

/**
 * Fetch stats and return with totals
 */
export async function getStatsWithTotals(projects: ProjectConfig[]): Promise<StatsResult> {
  const stats = await getStats(projects);

  return {
    projects: stats,
    totals: {
      downloads: {
        daily: stats.reduce((sum, s) => sum + (s.npm?.downloads.lastDay || 0), 0),
        weekly: stats.reduce((sum, s) => sum + (s.npm?.downloads.lastWeek || 0), 0),
        monthly: stats.reduce((sum, s) => sum + (s.npm?.downloads.lastMonth || 0), 0),
      },
      stars: stats.reduce((sum, s) => sum + (s.github?.stars || 0), 0),
      forks: stats.reduce((sum, s) => sum + (s.github?.forks || 0), 0),
      issues: {
        open: stats.reduce((sum, s) => sum + (s.github?.openIssues || 0), 0),
        closed: stats.reduce((sum, s) => sum + (s.github?.closedIssues || 0), 0),
      },
      prs: {
        open: stats.reduce((sum, s) => sum + (s.github?.openPRs || 0), 0),
        closed: stats.reduce((sum, s) => sum + (s.github?.closedPRs || 0), 0),
      },
    },
    generatedAt: new Date().toISOString(),
  };
}

// ============================================================================
// CLI
// ============================================================================

async function main() {
  const args = process.argv.slice(2);

  // Parse arguments
  let projects: ProjectConfig[] = [];
  let verbose = false;
  let init = false;
  let jsonOutput = false;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--verbose' || arg === '-v') {
      verbose = true;
    } else if (arg === '--init') {
      init = true;
    } else if (arg === '--json' || arg === '-j') {
      jsonOutput = true;
    } else if (arg === '--help' || arg === '-h') {
      printHelp();
      return;
    } else if (arg === '--version') {
      console.log('myprojectstats v1.0.0');
      return;
    } else if (arg === '--github' || arg === '-g') {
      while (args[i + 1] && !args[i + 1].startsWith('-')) {
        i++;
        projects.push({ github: args[i], name: args[i] });
      }
    } else if (arg === '--npm' || arg === '-n') {
      while (args[i + 1] && !args[i + 1].startsWith('-')) {
        i++;
        projects.push({ npm: args[i], name: args[i] });
      }
    } else if (!arg.startsWith('-')) {
      projects.push({ npm: arg, name: arg });
    }
  }

  // Handle --init
  if (init) {
    createDefaultConfig();
    return;
  }

  // If no args, load from config
  if (projects.length === 0) {
    projects = loadConfig();
    if (projects.length === 0) {
      if (jsonOutput) {
        console.log(JSON.stringify({ error: 'No projects configured' }));
        return;
      }
      printHelp();
      return;
    }
  }

  // JSON output mode
  if (jsonOutput) {
    const result = await getStatsWithTotals(projects);
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  console.log();
  console.log('  Fetching stats for ' + projects.length + ' project(s)...');

  const stats = await Promise.all(projects.map(fetchProjectStats));

  if (verbose) {
    printDetailedStats(stats);
  }

  printSummaryTable(stats);

  console.log();
  console.log('  ' + '─'.repeat(50));
  console.log(`  Generated: ${new Date().toLocaleString()}`);
  console.log();
}

function printHelp() {
  console.log(`
  📊 myprojectstats - npm & GitHub stats for your projects
  ─────────────────────────────────────────────────────────

  Usage:
    myprojectstats [packages...]           Fetch stats for npm packages
    myprojectstats --json                  Output as JSON
    myprojectstats --init                  Create config file

  Options:
    -n, --npm <packages...>     Specify npm packages
    -g, --github <repos...>     Specify GitHub repos (owner/repo)
    -j, --json                  Output as JSON (for API usage)
    -v, --verbose               Show detailed stats per project
    --init                      Create myprojectstats.config.json
    -h, --help                  Show this help
    --version                   Show version

  Examples:
    myprojectstats lodash axios react
    myprojectstats -n lodash -g lodash/lodash
    myprojectstats --json > stats.json

  Config file (myprojectstats.config.json):
    {
      "projects": [
        { "name": "My Package", "npm": "my-pkg", "github": "user/repo" }
      ]
    }

  API Usage:
    import { getStats, getStatsWithTotals } from 'myprojectstats';
    const stats = await getStats([{ npm: 'lodash', github: 'lodash/lodash' }]);

  More info: https://myprojectstats.com
`);
}

// Only run CLI if this is the main module
const isMainModule = process.argv[1]?.includes('myprojectstats') ||
                     process.argv[1]?.endsWith('index.ts') ||
                     process.argv[1]?.endsWith('index.js');

if (isMainModule) {
  main().catch(console.error);
}
