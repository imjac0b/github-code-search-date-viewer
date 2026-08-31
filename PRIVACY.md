# Privacy Policy for GitHub Code Search Date Viewer

Last updated: August 12, 2026

GitHub Code Search Date Viewer processes website content from GitHub code search pages to show each result's latest commit date and provide newest-first sorting.

## Data the extension processes

The extension reads hyperlinks and visible result metadata on GitHub code search pages. It requests the corresponding GitHub commit history pages and reads commit dates from their responses. Chrome Web Store classifies this information as **Website content**.

## How the data is used

This website content is used only to display latest-commit dates and sort the code search results shown in the current tab. Processing occurs locally in the browser. Temporary results are held in memory for the current page and are discarded when the page or extension context closes.

## Data collection, storage, and sharing

The developer does not receive, collect, store, sell, or share user data. The extension has no analytics, telemetry, advertising, developer-operated server, or persistent data storage.

The extension sends HTTPS requests only to GitHub to retrieve commit history pages through the user's existing GitHub session. GitHub processes those requests according to the [GitHub Privacy Statement](https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement).

## Permissions

The extension runs only on `https://github.com/search*`. This host access is required to read code search result links, retrieve same-origin commit history pages, display each file's latest commit date, and sort the visible results.

## Limited use

The extension's use of website content complies with the Chrome Web Store User Data Policy, including its Limited Use requirements. Data is used only to provide the extension's disclosed single purpose.

## Changes and contact

Updates to this policy will be published in this repository. Questions can be submitted through the project's [GitHub issue tracker](https://github.com/imjac0b/github-code-search-date-viewer/issues).
