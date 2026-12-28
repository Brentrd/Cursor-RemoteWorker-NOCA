# Orange Pi site files (`/noca`)

Copy **this folder’s contents** (not the parent repo) onto the Orange Pi so nginx serves them at `http://192.168.254.4/noca/`.

Use: type an English command, Send (or Ctrl+Enter). The page polls the mini PC until the written answer shows. Re-copy these files after UI updates.

Ubuntu 24.04 or 26.04 on the Pi does not matter for static files.

```bash
# On the Pi, after copying index.html, styles.css, app.js, config.js here:
# /var/www/html/noca/
```

`config.js` points the browser at the mini PC API:

```js
apiBase: "http://bdastrup-mini.lan:8788"
```

That API is **not** this folder. It runs on `bdastrup-mini` (`console-api/noca_console.py`). The Pi cannot reach the Multipass VM itself.

nginx snippet: `../deploy/nginx-noca.conf`.
