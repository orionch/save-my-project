// true = tool rows drawn by the engine in full (switched by /tools).
export type FullView = boolean

declare module 'claude-code' {
  interface PluginState {
    'diff-oneline': { full: FullView }
  }
}
