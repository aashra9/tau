// Node strips TypeScript types natively, but its ESM resolver still requires
// file extensions. Fall back to .ts/.tsx when a relative import has none so
// tests can import the same modules Vite resolves in the app.
import { registerHooks } from 'node:module';

registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (error) {
      if (specifier.startsWith('.') && context.parentURL) {
        for (const suffix of ['.ts', '.tsx', '/index.ts']) {
          try {
            return nextResolve(specifier + suffix, context);
          } catch {
            // Try the next extension.
          }
        }
      }
      throw error;
    }
  },
});
