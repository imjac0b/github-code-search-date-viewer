const RESULT_LINK_SELECTOR =
  'a[data-testid="link-to-search-result"][href*="/blob/"]';
const DATE_ATTRIBUTE = "data-code-search-date";
const DATE_SEPARATOR_ATTRIBUTE = "data-code-search-date-separator";
const SORT_CONTROL_ATTRIBUTE = "data-code-search-sort-control";
const SORT_BUTTON_ATTRIBUTE = "data-code-search-sort-button";
const SORT_TIMESTAMP_ATTRIBUTE = "data-code-search-sort-timestamp";
const MAX_CONCURRENT_REQUESTS = 4;

type CommitHistoryPayload = {
  payload?: {
    commitGroups?: CommitGroup[];
    commitsRefRoute?: {
      commitGroups?: CommitGroup[];
    };
  };
};

type CommitGroup = {
  commits?: Array<{
    authoredDate?: unknown;
    committedDate?: unknown;
  }>;
};

export default defineContentScript({
  matches: ["https://github.com/search*"],
  runAt: "document_idle",
  main(ctx) {
    const abortController = new AbortController();
    const dateCache = new Map<string, Promise<string | null>>();
    const originalCardPositions = new WeakMap<HTMLElement, number>();
    const requestWaiters: Array<() => void> = [];
    const dateFormatter = new Intl.DateTimeFormat(undefined, {
      dateStyle: "medium",
    });
    const dateTimeFormatter = new Intl.DateTimeFormat(undefined, {
      dateStyle: "medium",
      timeStyle: "short",
    });

    let activeRequests = 0;
    let nextCardPosition = 0;
    let scanQueued = false;
    let sortEnabled = false;
    let sortQueued = false;

    const isCodeSearchPage = () => {
      const url = new URL(window.location.href);
      return (
        url.pathname === "/search" && url.searchParams.get("type") === "code"
      );
    };

    const getHistoryUrl = (link: HTMLAnchorElement) => {
      const url = new URL(link.href, window.location.origin);
      const pathParts = url.pathname.split("/");

      if (
        url.origin !== window.location.origin ||
        pathParts[3] !== "blob" ||
        !/^[0-9a-f]{40}$/i.test(pathParts[4] ?? "") ||
        pathParts.length < 6
      ) {
        return null;
      }

      pathParts[3] = "commits";
      url.pathname = pathParts.join("/");
      url.search = "";
      url.hash = "";
      return url.href;
    };

    const acquireRequestSlot = async () => {
      if (activeRequests >= MAX_CONCURRENT_REQUESTS) {
        await new Promise<void>((resolve) => requestWaiters.push(resolve));
      }

      activeRequests += 1;
    };

    const releaseRequestSlot = () => {
      activeRequests -= 1;
      requestWaiters.shift()?.();
    };

    const getEmbeddedCommitDate = (historyDocument: Document) => {
      const embeddedData = historyDocument.querySelector<HTMLScriptElement>(
        'script[data-target="react-app.embeddedData"]',
      )?.textContent;

      if (!embeddedData) return null;

      try {
        const historyPayload = JSON.parse(embeddedData) as CommitHistoryPayload;
        const commitGroups =
          historyPayload.payload?.commitsRefRoute?.commitGroups ??
          historyPayload.payload?.commitGroups;
        const latestCommit =
          commitGroups?.[0]?.commits?.[0];
        const datetime =
          latestCommit?.committedDate ?? latestCommit?.authoredDate;
        return typeof datetime === "string" ? datetime : null;
      } catch {
        return null;
      }
    };

    const fetchLastUpdatedAt = async (historyUrl: string) => {
      await acquireRequestSlot();

      try {
        const response = await fetch(historyUrl, {
          credentials: "same-origin",
          headers: { Accept: "text/html" },
          signal: abortController.signal,
        });

        if (!response.ok) return null;

        const documentHtml = await response.text();
        const historyDocument = new DOMParser().parseFromString(
          documentHtml,
          "text/html",
        );
        const datetime =
          getEmbeddedCommitDate(historyDocument) ??
          historyDocument
            .querySelector("relative-time[datetime]")
            ?.getAttribute("datetime");

        if (!datetime || Number.isNaN(new Date(datetime).getTime()))
          return null;
        return datetime;
      } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError") {
          return null;
        }

        console.warn("[GitHub code search date viewer]", error);
        return null;
      } finally {
        releaseRequestSlot();
      }
    };

    const getLastUpdatedAt = (historyUrl: string) => {
      const cachedDate = dateCache.get(historyUrl);
      if (cachedDate) return cachedDate;

      const dateRequest = fetchLastUpdatedAt(historyUrl);
      dateCache.set(historyUrl, dateRequest);
      return dateRequest;
    };

    const getMetadataList = (link: HTMLAnchorElement) => {
      const title = link.closest(".search-title");
      const header = title?.parentElement?.parentElement;

      if (!header?.querySelector(":scope > button[aria-label]")) return null;
      return header.querySelector<HTMLUListElement>(
        ":scope > div:last-child > ul",
      );
    };

    const getResultsList = () =>
      document.querySelector<HTMLElement>('[data-testid="results-list"]');

    const getResultCard = (link: HTMLAnchorElement) => {
      const resultsList = link.closest<HTMLElement>(
        '[data-testid="results-list"]',
      );
      let card: HTMLElement | null = link;

      while (card?.parentElement && card.parentElement !== resultsList) {
        card = card.parentElement;
      }

      return card?.parentElement === resultsList ? card : null;
    };

    const getResultCards = (resultsList: HTMLElement) =>
      Array.from(resultsList.children).filter(
        (child): child is HTMLElement =>
          child instanceof HTMLElement &&
          Boolean(child.querySelector(RESULT_LINK_SELECTOR)),
      );

    const setSortButtonLabel = (
      button: HTMLButtonElement,
      label: string,
      loading: boolean,
    ) => {
      const labelElement = button.querySelector<HTMLElement>(
        '[data-component="text"]',
      );

      if (labelElement && labelElement.textContent !== label) {
        labelElement.textContent = label;
      } else if (!labelElement && button.textContent !== label) {
        button.textContent = label;
      }

      if (button.disabled !== loading) button.disabled = loading;

      const busyState = String(loading);
      if (button.getAttribute("aria-busy") !== busyState) {
        button.setAttribute("aria-busy", busyState);
      }
    };

    const sortResults = () => {
      sortQueued = false;
      if (!sortEnabled) return;

      const resultsList = getResultsList();
      const sortButton = document.querySelector<HTMLButtonElement>(
        `[${SORT_BUTTON_ATTRIBUTE}]`,
      );

      if (!resultsList || !sortButton) return;

      if (resultsList.querySelector(`[${DATE_ATTRIBUTE}="loading"]`)) {
        setSortButtonLabel(sortButton, "Loading dates...", true);
        return;
      }

      const resultCards = getResultCards(resultsList);
      resultCards.forEach((card) => {
        if (!originalCardPositions.has(card)) {
          originalCardPositions.set(card, nextCardPosition);
          nextCardPosition += 1;
        }
      });

      const sortedCards = [...resultCards].sort((first, second) => {
        const firstTimestamp = Number(
          first.getAttribute(SORT_TIMESTAMP_ATTRIBUTE) ?? "-Infinity",
        );
        const secondTimestamp = Number(
          second.getAttribute(SORT_TIMESTAMP_ATTRIBUTE) ?? "-Infinity",
        );

        return (
          secondTimestamp - firstTimestamp ||
          (originalCardPositions.get(first) ?? 0) -
            (originalCardPositions.get(second) ?? 0)
        );
      });

      if (resultCards.some((card, index) => card !== sortedCards[index])) {
        const sortedCardIterator = sortedCards.values();
        const reorderedChildren = Array.from(resultsList.children).map(
          (child) =>
            child instanceof HTMLElement &&
            child.querySelector(RESULT_LINK_SELECTOR)
              ? (sortedCardIterator.next().value ?? child)
              : child,
        );
        resultsList.replaceChildren(...reorderedChildren);
      }

      setSortButtonLabel(sortButton, "Newest first", false);
      sortButton.setAttribute("aria-pressed", "true");
    };

    const queueSort = () => {
      if (!sortEnabled || sortQueued) return;
      sortQueued = true;
      queueMicrotask(sortResults);
    };

    const ensureSortControl = () => {
      if (document.querySelector(`[${SORT_CONTROL_ATTRIBUTE}]`)) return;

      const saveButton = Array.from(
        document.querySelectorAll<HTMLButtonElement>("main button"),
      ).find((button) => button.textContent?.trim() === "Save");
      const saveButtonWrapper = saveButton?.parentElement;

      if (!saveButton || !saveButtonWrapper) return;

      const sortButtonWrapper = saveButtonWrapper.cloneNode(
        false,
      ) as HTMLElement;
      const sortButton = saveButton.cloneNode(true) as HTMLButtonElement;
      sortButtonWrapper.setAttribute(SORT_CONTROL_ATTRIBUTE, "");
      sortButton.setAttribute(SORT_BUTTON_ATTRIBUTE, "");
      sortButton.setAttribute(
        "aria-label",
        "Sort results by newest file update",
      );
      sortButton.setAttribute("aria-pressed", String(sortEnabled));
      sortButton.title = "Sort results by newest file update";
      sortButton.querySelector("svg")?.remove();
      setSortButtonLabel(
        sortButton,
        sortEnabled ? "Newest first" : "Sort by newest",
        false,
      );
      sortButton.addEventListener("click", () => {
        sortEnabled = true;
        queueSort();
      });

      sortButtonWrapper.append(sortButton);
      saveButtonWrapper.insertAdjacentElement("afterend", sortButtonWrapper);
    };

    const createMetadata = (list: HTMLUListElement) => {
      const existingItem = list.querySelector(":scope > li");
      const existingSeparator = list.querySelector(
        ':scope > span[aria-hidden="true"]',
      );

      const separator = document.createElement("span");
      separator.className = existingSeparator?.className ?? "";
      separator.setAttribute("aria-hidden", "true");
      separator.setAttribute(DATE_SEPARATOR_ATTRIBUTE, "");
      separator.textContent = "·";

      if (!existingSeparator) {
        separator.style.marginInline = "var(--base-size-4, 4px)";
      }

      const item = document.createElement("li");
      item.className = existingItem?.className ?? "";
      item.setAttribute(DATE_ATTRIBUTE, "loading");
      item.setAttribute("aria-label", "Last file update");
      item.style.color = "var(--fgColor-muted)";
      item.textContent = "Loading date...";

      if (existingItem || existingSeparator) list.append(separator);
      list.append(item);
      return item;
    };

    const enhanceResult = async (link: HTMLAnchorElement) => {
      const historyUrl = getHistoryUrl(link);
      const metadataList = getMetadataList(link);

      if (
        !historyUrl ||
        !metadataList ||
        metadataList.querySelector(`:scope > [${DATE_ATTRIBUTE}]`)
      ) {
        return;
      }

      const item = createMetadata(metadataList);
      const datetime = await getLastUpdatedAt(historyUrl);

      if (!item.isConnected) return;

      if (!datetime) {
        item.setAttribute(DATE_ATTRIBUTE, "error");
        item.title = "The file history could not be loaded";
        item.textContent = "Date unavailable";
        queueSort();
        return;
      }

      const date = new Date(datetime);
      const time = document.createElement("time");
      time.dateTime = datetime;
      time.title = dateTimeFormatter.format(date);
      time.textContent = dateFormatter.format(date);

      const resultCard = getResultCard(link);
      if (resultCard) {
        const currentTimestamp = Number(
          resultCard.getAttribute(SORT_TIMESTAMP_ATTRIBUTE) ?? "0",
        );
        resultCard.setAttribute(
          SORT_TIMESTAMP_ATTRIBUTE,
          String(Math.max(currentTimestamp, date.getTime())),
        );
      }

      item.setAttribute(DATE_ATTRIBUTE, "ready");
      item.title = `Last file update: ${dateTimeFormatter.format(date)}`;
      item.replaceChildren(time);
      queueSort();
    };

    const removeMetadata = () => {
      document
        .querySelectorAll(
          `[${DATE_ATTRIBUTE}], [${DATE_SEPARATOR_ATTRIBUTE}], [${SORT_CONTROL_ATTRIBUTE}]`,
        )
        .forEach((element) => element.remove());
    };

    const scanResults = () => {
      scanQueued = false;

      if (!isCodeSearchPage()) {
        removeMetadata();
        return;
      }

      ensureSortControl();
      document
        .querySelectorAll<HTMLAnchorElement>(RESULT_LINK_SELECTOR)
        .forEach((link) => void enhanceResult(link));
      queueSort();
    };

    const queueScan = () => {
      if (scanQueued) return;
      scanQueued = true;
      queueMicrotask(scanResults);
    };

    const observer = new MutationObserver(queueScan);
    observer.observe(document.documentElement, {
      childList: true,
      subtree: true,
    });
    ctx.addEventListener(window, "wxt:locationchange", queueScan);
    ctx.onInvalidated(() => {
      observer.disconnect();
      abortController.abort();
      removeMetadata();
    });

    queueScan();
  },
});
