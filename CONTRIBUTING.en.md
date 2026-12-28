# Contributing to ARCONTE

[Español](CONTRIBUTING.md)

You can write in English or Spanish.

## Report a problem or share an idea

Search the [issues](https://github.com/L10IA/ARCONTE/issues) first. If yours isn’t there, open one with the matching template. Remove keys, account names and personal paths before attaching screenshots or logs.

Security problems go through the [private channel](SECURITY.en.md).

## Propose a change

1. For anything bigger than a fix, open an issue first and tell us your plan.
2. Create a branch from `main` and set up your environment. You need Node.js 24.14 or later.

   ```sh
   npm ci
   npm run check
   npm run test:integration
   ```

3. Add a test that fails without your change. If you touch the interface, run `npm run test:e2e` too. Those tests open ARCONTE windows on your screen.
4. Open the pull request and explain what changes for people who use ARCONTE.

## Project rules

- **Text in two languages.** The interface is written in Spanish, and its English translation lives in `apps/desktop/src/i18n/en/`. A test fails if one is missing. See the [localization guide](docs/localization/README.md). If you don’t speak Spanish, write your text in English and we’ll help with the rest.
- **No secrets or real data.** Use made-up accounts, keys and projects in code, tests and screenshots.
- **Permissions in plain sight.** No change may send data, run commands or write outside the project without the person’s permission.
- **The amber square** means work in progress or a decision waiting. Don’t use it for errors or decoration.
- **New dependencies.** Explain why they’re needed and check that their license is compatible with MIT.

If you used an AI agent, review its work as if it were your own. You’re responsible for what you submit.

By contributing, you agree to release your work under the [MIT license](LICENSE) and to follow the [code of conduct](CODE_OF_CONDUCT.en.md).
