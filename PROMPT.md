# Prompt

Open this repo in your coding agent and paste this:

```text
Set up and deploy this support triage function to my own Catalyst by Zoho project.

Read README.md and AGENTS.md first and follow them. Then:

1. Check that I have Node.js 22 or later and the Catalyst CLI, and that I'm logged in. If I'm not, ask me to run `catalyst login` myself.
2. Ask me for my Catalyst org ID and project ID. Don't guess them or pick a project for me.
3. Tell me exactly how to create the SupportMessages and TriageClaims tables in the console, with every column, type and setting from the README. Wait until I say it's done.
4. Link the folder with `catalyst init` as in the README and keep the existing catalyst.json.
5. Copy catalyst-config.example.json to catalyst-config.json in functions/support_triage and put a new random TRIAGE_SECRET in it. Don't print it in chat. Check that git ignores the file.
6. Ask me to put my own ANTHROPIC_API_KEY in that file. Don't ask me to paste it in chat.
7. Run `npm run install:function` and `npm test`. Stop if anything fails.
8. Show me the project you will deploy to and wait for my yes. Then run `catalyst deploy --only functions:support_triage`.
9. Tell me that a test message makes a paid Claude call. If I say yes, send the curl example from the README to the URL that deploy prints, then send it again and check that the second reply has "duplicate": true.

Don't weaken the secret check to get past an error. If something in the README turns out to be wrong, tell me.
```
