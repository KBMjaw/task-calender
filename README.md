# Task Tracker

A simple employee task calendar that installs on the phone (PWA). Data is kept in your own Google Sheet.

- **Admin** creates logins, gives daily, weekly and monthly tasks, sets leave days and holidays, and sees everyone's tracker.
- **Employee** ticks their own tasks and sees only their own tracker.

## Setup

### 1. Google Sheet and backend

1. Create a new Google Sheet. Keep it private: do not share it with employees.
2. Open **Extensions > Apps Script**. Delete what is there and paste all of [`apps-script/Code.gs`](apps-script/Code.gs). Save.
3. Choose the function `setup` at the top and press **Run**. Allow the permissions. Google shows an "unverified app" warning because this is your own script: choose **Advanced > Go to project**.
4. The **Execution log** shows the admin username and password. Note them down.
5. Choose **Deploy > New deployment > Web app**. Set *Execute as* to **Me** and *Who has access* to **Anyone**. Deploy and copy the web app URL, which ends in `/exec`.

"Anyone" only lets the app reach the script. Every request still needs a login.

### 2. App

1. Paste the URL into [`docs/config.js`](docs/config.js) and commit.
2. In GitHub open **Settings > Pages**, choose **Deploy from a branch**, pick the branch and the `/docs` folder.
3. Open the Pages link, log in as admin, and change the password in **Profile**.

### 3. Employees

Create their logins in **Settings**, add tasks in **Tasks**, then send them the link. On the phone they choose **Add to Home Screen** and turn on reminders in **Profile**. On iPhone, reminders work only from the installed app.

## Rules

| | Rule |
|---|---|
| Tick | Counts at once, no approval. In the tracker, tap a box of today: ✓ done, ~ in progress, ✕ not completed |
| Late | Can be ticked until the day after the day, week or month ends. Then only the admin can change it |
| Week | Monday to Sunday, counted in the month that holds its Thursday |
| Leave | Weekly off days (shown by name, such as Sunday) and holidays (shown as Leave) are not counted |
| Reminder | Once a day, at the hour set in Settings, on working days. Daily tasks every day; weekly and monthly tasks from the last working day of the week or month |
| Progress | Admins see it under the bell on the Team page. With notifications turned on there, they also get a message when an employee reaches 25%, 50% and 100% of today's daily tasks |
| Score | Done ÷ (done + overdue + missed). Work still open today does not lower it |

The time zone is India. Change `TIME_ZONE` at the top of the script if needed.

## Roles

Click the pencil next to a person in **Settings** to edit their details, role, password and switches.

| Role | Can do |
|---|---|
| Employee | Tick their own tasks and see their own tracker |
| Manager | See the whole team, give and stop tasks, change marks. No logins or settings |
| Admin | Everything |

You cannot change your own role or turn off your own login, so one admin always remains. Archived people keep all their marks and can be restored. Contact details are kept in the `Details` sheet and sent to admins only.

## Order of the tasks

On the **Tasks** page, admins and managers drag a task up or down by its dots (with a mouse, by the whole row). With the keyboard: focus the dots and press the up or down arrow. The employee sees the same order.

## Task Buddy

A small animated character (`docs/buddy.js`, no library or paid service) in the bottom-right corner. It greets, reminds, and celebrates after the sheet has saved a tick: chocolate and stars for each task, a trophy for the whole day, a medal for the week and a crown for the month. Admins see it celebrate when an employee, or everyone, has finished. Each reward is given once.

The chocolate button on the Today and Team pages turns it on or off. Change parts of it in **Profile > Preferences** (admins also in **Settings**), under **Reward Companion**. It follows the device's reduced-motion setting and stops while the tab is hidden.

## Good to know

- **Profile photos** are moved and zoomed into place, then saved as a small picture, as text in the `Users` sheet.
- **Lost admin password:** run `resetAdminPassword` in Apps Script and read the log.
- **Updating the backend:** paste the new `Code.gs`, then **Deploy > Manage deployments > Edit > New version**. The URL stays the same.
- Apps Script is slower than a normal server and has daily limits, so this suits a small team.

## Development

Needs Node 22 or newer, nothing to install. `npm run demo` runs the app with sample data, `npm test` runs the tests, and `npm run build` regenerates `apps-script/Code.gs` after changing `server/` or `docs/logic.js`.
