import fs from "fs";
import path from "path";
import {tmpdir} from "os";
import {fileURLToPath} from "url";
import {parseArgs} from "util";
import {execFileSync} from "child_process";

import Mocha from "mocha";
import {Builder, By, until} from "selenium-webdriver";
import chrome from "selenium-webdriver/chrome.js";
import firefox from "selenium-webdriver/firefox.js";
import {getBinaryPaths} from "selenium-webdriver/common/driverFinder.js";

const currentFile = fileURLToPath(import.meta.url);
const rootDir = path.dirname(currentFile);
const srcDir = path.resolve(rootDir, path.join("..", "src"));

const POLL_INTERVAL = 300;

let context = null;

async function launchDriver({profileDirectory, browserName, exePath, headless}) {
  if (browserName === "chromium") {
    const options = new chrome.Options();
    if (exePath) { options.setBinaryPath(exePath); }
    if (headless) { options.addArguments("--headless=new"); }
    options.addArguments(`--user-data-dir=${profileDirectory}`);
    options.addArguments(`--load-extension=${srcDir}`);
    options.addArguments("--log-level=3");
    options.addArguments("--no-first-run");
    options.addArguments("--disable-backgrounding-occluded-windows");
    options.addArguments("--disable-background-timer-throttling");
    options.addArguments("--disable-background-networking");
    options.addArguments("--disable-default-apps");
    options.setUserPreferences({
      "download.default_directory": path.join(profileDirectory, "downloads"),
      "download.prompt_for_download": false,
      "download.directory_upgrade": true,
    });

    return {
      driver: await new Builder()
        .forBrowser("chrome")
        .setChromeOptions(options)
        .build(),
      options,
    };
  }

  if (browserName === "firefox") {
    const options = new firefox.Options();
    if (exePath) { options.setBinary(exePath); }
    if (headless) { options.addArguments("-headless"); }
    options.addArguments("-profile", profileDirectory);

    // disable auto update
    options.setPreference("app.update.auto", false);
    options.setPreference("app.update.enabled", false);
    options.setPreference("app.update.silent", false);
    options.setPreference("app.update.mode", 0);
    options.setPreference("app.update.service.enabled", false);
    options.setPreference("app.update.background.interval", 0);
    options.setPreference("browser.download.dir", path.join(profileDirectory, "downloads"));
    options.setPreference("browser.download.folderList", 2);
    options.setPreference("browser.download.useDownloadDir", true);
    options.setPreference("browser.helperApps.neverAsk.saveToDisk", "text/plain, application/x-maff");

    const version = (() => {
      const {browserPath} = getBinaryPaths(options);
      const output = execFileSync(browserPath, ["--version"], {encoding: "utf8"});
      const match = output.match(/\b(\d+)\./);
      if (!match) {
        throw new Error(`Unable to detect Firefox version: ${output}`);
      }
      return Number(match[1]);
    })();

    const service = new firefox.ServiceBuilder();
    if (version >= 138) { service.addArguments("--allow-system-access"); }

    return {
      driver: await new Builder()
        .forBrowser("firefox")
        .setFirefoxService(service)
        .setFirefoxOptions(options)
        .build(),
      options,
    };
  }

  throw new Error(`Unsupported browser: ${browserName}`);
}

async function loadExtensions({driver, browserName, options}) {
  if (browserName === "chromium") {
    const {extensionId, extensionUrl} = await (async () => {
      const timeout = 8000;
      const startTime = Date.now();
      while (Date.now() - startTime < timeout) {
        const result = await driver.sendAndGetDevToolsCommand("Target.getTargets", {});
        const targets = result.targetInfos.filter(t => (
          ["service_worker", "background_page"].includes(t.type) &&
          t.url.startsWith("chrome-extension://")
        ));
        if (targets.length) {
          let extensionId, extensionUrl;
          for (const target of targets) {
            const u = new URL(target.url);
            extensionId = u.host;
            extensionUrl = `${u.protocol}//${u.host}/`;
          }
          return {extensionId, extensionUrl};
        }
        await new Promise(resolve => setTimeout(resolve, POLL_INTERVAL));
      }
      throw new Error("Unable to find the installed extension.");
    })();

    // restart the driver with tweaked arguments
    {
      await driver.quit();

      // add CLI argument to allow webRequestBlocking permission
      options.addArguments(`--allowlisted-extension-id=${extensionId}`);

      driver = await new Builder()
        .forBrowser("chrome")
        .setChromeOptions(options)
        .build();
    }

    return {driver, extensionId, extensionUrl};
  }

  if (browserName === "firefox") {
    const capabilities = await driver.getCapabilities();
    const version = Number(capabilities.get("browserVersion").match(/^\d+/)[0]);

    const extensionId = await driver.installAddon(srcDir, true);

    await driver.setContext("chrome");
    const extensionUrl = await driver.executeScript((extId) => {
      // eslint-disable-next-line
      return WebExtensionPolicy.getByID(extId).getURL("");
    }, extensionId);
    await driver.setContext("content");

    // grant host permission in older Firefox
    if (version < 127) {
      await driver.get("about:addons");
      const tab = await driver.wait(
        until.elementLocated(By.css('button[role="tab"][name="extension"]')),
        5000,
      );
      tab.click();
      const cardAnchor = await driver.wait(
        until.elementLocated(By.css(`[addon-id="${extensionId}"] h3 a`)),
        5000,
      );
      await driver.executeScript(e => e.click(), cardAnchor);
      const permBtn = await driver.wait(
        until.elementLocated(By.css(`[addon-id="${extensionId}"] [name="permissions"]`)),
        5000,
      );
      permBtn.click();
      const permInput = await driver.wait(
        until.elementLocated(By.css(`[addon-id="${extensionId}"] [permission-all-sites]`)),
        5000,
      );
      await driver.executeScript(e => e.click(), permInput);
    }

    return {driver, extensionId, extensionUrl};
  }

  throw new Error(`Unsupported browser: ${browserName}`);
}

async function runTestSuite({browserName, exePath, headless, grep, reporter, keepOpen}) {
  const profileDirectory = await fs.mkdtempSync(path.join(tmpdir(), "web-monitor-tests-"));

  let driver = null;
  let failed;

  try {
    console.debug("Launching browser with profile: %s", profileDirectory);
    const {driver: newDriver, options} = await launchDriver({profileDirectory, browserName, exePath, headless});
    driver = newDriver;

    const {driver: updatedDriver, extensionId, extensionUrl} = await loadExtensions({driver, browserName, options});
    driver = updatedDriver;

    // run tests
    context = {driver, extensionUrl, grep, reporter};
    const mocha = new Mocha({
      grep,
      reporter,
      timeout: 60000,
      slow: 10000,
    });
    mocha.addFile(path.resolve(rootDir, "./browser.test.mjs"));

    await mocha.loadFilesAsync();
    const failures = await new Promise((resolve) => mocha.run(resolve));
    failed = failures > 0;
  } catch (ex) {
    console.error(ex);
    failed = true;
  } finally {
    if (driver) {
      if (keepOpen) {
        console.debug("Waiting for browser shutdown ...");
        while (true) {
          try {
            await driver.getAllWindowHandles();
          } catch {
            break;
          }
          await new Promise(resolve => setTimeout(resolve, POLL_INTERVAL));
        }
      } else {
        console.debug("Shutting down browser ...");
        await driver.quit();
      }
    }

    console.debug("Removing profile directory ...");
    await fs.rmSync(profileDirectory, {recursive: true, force: true});
  }

  return failed;
}

function isMain() {
  const entryFile = process.argv[1];
  if (!entryFile) { return false; }
  return currentFile === path.resolve(entryFile);
}

async function main() {
  const args = parseArgs({
    options: {
      "help": {
        type: "boolean",
        short: "h",
      },
      "browser": {
        type: "string",
        default: "firefox",
        short: "b",
      },
      "exe-path": {
        type: "string",
        short: "e",
      },
      "headed": {
        type: "boolean",
      },
      "keep": {
        type: "boolean",
      },
      "grep": {
        type: "string",
        default: "",
        short: "g",
      },
      "verbose": {
        type: "boolean",
        short: "v",
      },
    },
  });

  if (args.values.help) {
    const usage = `\
Usage: node ./test/browser-runner.js [options ...]

Options:
  -h, --help             Display usage help.
  -b, --browser BROWSER  The browser to test. {firefox,chromium}
  -e, --exe-path PATH    The browser executable path.
  --headed               Launch the browser headedly.
  --keep                 Keep the browser open after tests done.
  -g, --grep PATTERN     The matching regex pattern for tests to run.
  -v, --verbose          Show verbose output.
`;
    process.stdout.write(usage);
    process.exit(0);
  }

  const failed = await runTestSuite({
    browserName: args.values["browser"],
    exePath: args.values["exe-path"],
    headless: !args.values["headed"],
    keepOpen: args.values["keep"] && !args.values["headless"],
    grep: args.values["grep"],
    reporter: args.values["verbose"] ? "spec" : "dot",
  });

  if (failed) {
    process.exitCode = 1;
  }
}

if (isMain()) {
  main();
}

export {
  POLL_INTERVAL,
  context,
};
