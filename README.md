# script-key-tokens

![AI-DECLARATION: auto](https://img.shields.io/badge/䷼%20AI--DECLARATION-auto-ede9fe?labelColor=ede9fe)

> **Status: contract approved, code not reviewed by a person.** The owner
> approved the contract on 2026-12-27. Claude, an AI coding agent, wrote the
> code, the tests and this page to it, and no human has reviewed them. It has
> only been run on Windows 10: its checks for Linux and macOS have never run on
> either. Details in [AI-DECLARATION.md](AI-DECLARATION.md).

Lets a script that runs with nobody present, such as a scheduled task, call a
service as itself. A command makes a key pair on the machine that runs the
script and keeps the private half where only that account can read it. The
script then signs a new token, good for a minute, for each request. The
service has the public half in its settings, and takes such tokens as that one
caller. Needs Node 22.18 or later.

## Make a key

On the machine that will run the script, as the account that will run it:

```console
$ make-script-key nightly-import
{"name":"nightly-import","publicKey":{"kty":"EC","crv":"P-256","x":"…","y":"…"}}
```

What it prints is no secret. Put `publicKey` in the settings of the one service
the key is for. `make-script-key nightly-import --replace` makes a new key of
the same name.

Replacing a key doesn't end the old one. Only taking its public half out of
the service's settings does.

| Exit code | Meaning |
| --- | --- |
| 0 | The key is made, and printed as one line of JSON |
| 1 | Refused; standard error starts with the reason, such as `key-exists:` |
| 2 | Wrong arguments |
| 3 | Anything else went wrong |

## Sign tokens

```js
import { openScriptKey } from 'script-key-tokens';

const key = await openScriptKey('nightly-import');

const response = await fetch('https://service.example/graphql', {
  method: 'POST',
  headers: {
    authorization: `Bearer ${await key.signToken({
      issuer: 'urn:nightly-import', // as the service's settings have it
      audience: 'https://service.example/',
    })}`,
    'content-type': 'application/json',
  },
  body: JSON.stringify({ query: '{ items { name } }' }),
});
```

Open the key once, and call `signToken` for each request. A token lasts 60
seconds, or up to 300 with `lifetimeSeconds`.

## Where the private half is

In `.script-key-tokens` in the account's home folder, and nowhere else. Nothing
prints or exports it. Making a key and opening one both refuse, with
`not-private` or `synced-or-roaming`, when another account has any right to the
folder or the key, or can change what is in the home folder; when either is a
link; and when the home folder is synced, roams or isn't on a local disk. They
also refuse when they can't tell. Rights are never repaired: put them right by
hand, or delete the folder and make the key again.

Anything that runs as the account, and an administrator of the machine, can
still use the key.

On Windows the checks run Windows PowerShell, so opening a key takes about a
half a second there. Signing doesn't. Where a policy holds PowerShell to its
Constrained Language Mode the rights can't be read, so every key is refused.

[spec/api.d.ts](spec/api.d.ts) is the full contract.

## Work on it

`npm test` builds, type-checks and runs the tests. They keep keys in temporary
folders, never in your own home folder.
