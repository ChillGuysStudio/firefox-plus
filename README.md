![Firefox Browser](./docs/readme/readme-banner.svg)

[Firefox](https://firefox.com/) is a fast, reliable and private web browser from the non-profit [Mozilla organization](https://mozilla.org/).

### Contributing

To learn how to contribute to Firefox read the [Firefox Contributors' Quick Reference document](https://firefox-source-docs.mozilla.org/contributing/contribution_quickref.html).

We use [bugzilla.mozilla.org](https://bugzilla.mozilla.org/) as our issue tracker, please file bugs there.

### Resources

* [Firefox Source Docs](https://firefox-source-docs.mozilla.org/) is our primary documentation repository
* Nightly development builds can be downloaded from [Firefox Nightly page](https://www.mozilla.org/firefox/channel/desktop/#nightly)

If you have a question about developing Firefox, and can't find the solution
on [Firefox Source Docs](https://firefox-source-docs.mozilla.org/), you can try asking your question on Matrix at
chat.mozilla.org in the [Introduction channel](https://chat.mozilla.org/#/room/#introduction:mozilla.org).

## Firefox Plus: build, run and test

Firefox Plus adds a floating chat to every browser window. It can answer a
question from a screenshot, fill in Moodle quizzes, and take attached files.
For details on the chat itself, see
[browser/components/nativechat/README.md](browser/components/nativechat/README.md).

### Get the code

```sh
git clone --recurse-submodules git@github.com:ChillGuysStudio/firefox-plus.git
cd firefox-plus
```

If you already cloned without `--recurse-submodules`, run
`git submodule update --init` to get the `moodle-example` folder.

### Build and run

The first time, install the build tools. Choose the desktop browser when asked:

```sh
./mach bootstrap
```

Then build and start the browser:

```sh
./mach build   # the first full build takes a long time
./mach run
```

After you change only JavaScript, CSS, HTML or `.ftl` files, `./mach build faster`
is enough and takes seconds. After changing C++ or Rust, use `./mach build`.

### Set up the chat

1. Press **Alt+C** in the browser, or click the chat button in the bottom-right
   corner of the page.
2. Click the **Settings** button at the top of the chat, choose a provider, and enter its API key and
   model.

To use OpenCode v2 instead of an API key:

```sh
opencode service start
opencode pair
```

Paste the pair link that `opencode pair` prints into the chat's server URL
field. Then pick a model, or leave it empty to use the server's default.

### Shortcuts

| Keys | What it does |
| --- | --- |
| Alt+C | Open or close the chat |
| Alt+Shift+C | Hide or show the chat and its button |
| Alt+Q | Screenshot the page and answer the question in it |
| Alt+Shift+Q, or four quick clicks on a page | Screenshot the page, answer the question, and select the answer on the page |
| Alt+A | Answer and fill in the Moodle quiz questions on the page |
| Alt+R | Start a new conversation and remove its attached files |
| Alt+Shift+R | Move a lost chat button back to the bottom-right corner |

Attach files with the paperclip button in the chat, or drop or paste them into
it.

### Try autofill on a real Moodle

`moodle-example` runs a Moodle 5.3 site in Docker, with one quiz that has a
question of every standard type. You need Docker with Compose.

The first time, download Moodle and install the site:

```sh
cd moodle-example
git clone --depth 1 -b MOODLE_503_STABLE https://github.com/moodle/moodle.git .build/moodle
cp tools/config.php .build/moodle/config.php
docker compose -f tools/docker-compose.yml up -d
until docker compose -f tools/docker-compose.yml exec -T db pg_isready -U moodle -d moodle; do sleep 1; done
docker compose -f tools/docker-compose.yml exec -T -u www-data webserver php admin/cli/install_database.php \
    --lang=en --agree-license --adminuser=admin --adminpass='Admin123!' \
    --adminemail=admin@example.com --fullname="Mount Orange School" --shortname="Mount Orange"
docker compose -f tools/docker-compose.yml exec -T -u www-data webserver php /opt/tools/setup.php
```

After that, start and stop it with:

```sh
docker compose -f tools/docker-compose.yml up -d     # start
docker compose -f tools/docker-compose.yml down      # stop, keeps the site
docker compose -f tools/docker-compose.yml down -v   # stop and delete the site
```

To try autofill:

1. In Firefox Plus, open http://localhost:8765 and log in as `student` with
   password `Student123!`. The admin account is `admin` / `Admin123!`.
2. Open the course "Quiz Sandbox: All Question Types", then the quiz "All
   question types", and click **Attempt quiz**.
3. On each page, press **Alt+A** and wait for the chat to say it is done, then
   go to the next page.
4. Click **Finish attempt**, then **Submit all and finish**. The review page
   shows Moodle's grade for every question.

The quiz allows any number of attempts. If port 8765 is taken, start Moodle with
`MOODLE_PORT=8766` set for every `docker compose` command, including the install
commands.

Without Docker, you can open the offline copy in `moodle-example/site` instead.
It shows the same questions but does not grade them. See
[moodle-example/README.md](moodle-example/README.md).

### Run the tests

```sh
./mach xpcshell-test browser/components/nativechat/tests/unit
./mach mochitest --headless browser/components/nativechat/tests/browser
./mach lint browser/components/nativechat browser/base/content/native-chat.css
```

The unit tests cover providers, quiz prompts, attachments and saved history. The
browser tests open real windows and check the chat, its shortcuts, attached files,
and autofill on a page that copies Moodle's quiz markup, with fake providers
instead of real models.
