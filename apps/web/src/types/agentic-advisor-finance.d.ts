/** @profullstack/agentic-advisor-finance ships plain JS; these are the parts b1dz uses. */
declare module '@profullstack/agentic-advisor-finance' {
  export interface AdvisorCommandFile {
    name: string;
    description: string;
    argumentHint: string;
    pack?: string;
    packTitle?: string;
    prompt: string;
  }
  export const DISCLAIMER: string;
  export function loadCommands(dir?: string): AdvisorCommandFile[];
  export function splitCommand(text: string, commands?: AdvisorCommandFile[]): { command: AdvisorCommandFile; arg: string } | null;
  export function expand(text: string, commands?: AdvisorCommandFile[], today?: Date): { role: 'system' | 'user'; content: string }[];
  export function advisorLink(handle?: string): string;
}
