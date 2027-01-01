/**
 * What an outside service may be allowed to do (site/history/integration-oauth-design.md), and each
 * scope in the words the consent page shows. utils/service-scope.ts holds what each one reaches.
 */
export const SCOPES = {
  "recipients:check": "Check whether people can be sent items",
  "content:submit": "Create items for you. They are held until you release them",
  "content:change": "Change your held items, including who they are for",
  "content:revoke": "Revoke any of your items",
  "readers:read": "See who has read your items, and see your list of items",
} as const;
export type Scope = keyof typeof SCOPES;
export const SCOPE_NAMES = Object.keys(SCOPES) as Scope[];
export const DEFAULT_GRANT_DAYS = 90;
export const MAX_GRANT_DAYS = 365;
