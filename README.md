# Saito Tip

Tip the author of any RedSquare post in SAITO, straight from your wallet to theirs.

Made by **zaitopath**.

**No fees. No middleman. Open source.** Tip takes no cut and never holds anyone's money.

<img src="screenshots/dialog.png" alt="The tip box, with buttons for 1, 10, 100 or another amount" width="600">

## Install

1. Download [`tip.saito`](https://github.com/zaitopath/saito-tip/releases/latest/download/tip.saito).
2. Back up your Saito wallet if you haven't already.
3. Open [RedSquare](https://saito.io/redsquare), then open the **☰** menu and choose **Add App**.
4. Drop in `tip.saito` and click **Install**. The page reloads by itself.

The install screen says "Publisher unknown" because the file isn't signed. You can read all of the code in [`tip/tip.js`](tip/tip.js), or build the file yourself (see below).

Tip is installed only in the browser you add it to.

## Send a tip

1. On someone else's post, tap **⋯** and then **Send a tip**.
2. Pick 1, 10, 100 or **Other**.
3. Tap **Send**.

You can also use the **Tip** link on someone's profile.

Tips are final. They can't be undone.

<img src="screenshots/menu.png" alt="Send a tip in a post's menu" width="600">

## Good to know

- **Fees:** Tip charges nothing. If your wallet has a Saito network fee set, the tip box shows it before you send.
- **People without Tip still get paid.** They just don't see the "💰 tipped you" message.
- **The "💰 tipped" label is only what your own browser has seen.** It isn't a public total.
- **Quote posts** tip the person who wrote the quote.

## What has been tested

This is an early release (v0.9.0).

- On a local Saito test chain: sending, receiving, wrong amounts, double taps, reloads, a phone-sized screen, and tipping someone who doesn't have Tip.
- On saito.io: installing it and sending a tip.
- Not yet checked on saito.io: the "tipped you" message on the receiving side, and installing on a real phone.

Found a problem? Please [open an issue](https://github.com/zaitopath/saito-tip/issues). Never post your private key or wallet backup.

## Build it yourself

You need a working copy of [Saito](https://github.com/SaitoTech/saito) with its packages installed and its code compiled.

1. Zip the `tip` folder so the zip contains `tip/tip.js`.
2. In Saito's `node` folder, run:

   ```bash
   npm run .saito -- --zip /path/to/tip.zip --slug tip
   ```

3. The result is `dist/mods/saito/tip.saito`.

On Windows, don't make the zip with PowerShell's `Compress-Archive`. Version 5.1 writes the path in a way Saito's Linux tools can't read.

## License

The code in this repo is [MIT](LICENSE). The built `tip.saito` file also includes parts of Saito's own code and [bignumber.js](https://github.com/MikeMcl/bignumber.js) (MIT), which belong to their authors.

This is a community module. It isn't made by the Saito team.
