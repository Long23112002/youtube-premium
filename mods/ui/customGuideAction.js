import { configChangeEmitter, configRead, configWrite } from "../config.js";
import getCommandExecutor from "./customCommandExecution.js";
import { GuideEntryRenderer } from "./ytUI.js";

const origParse = JSON.parse;
JSON.parse = function () {
    const r = origParse.apply(this, arguments);
    if (
        !r ||
        typeof r !== 'object' ||
        !Array.isArray(r.items) ||
        r.items.length === 0 ||
        !r.items[0] ||
        !r.items[0].guideSectionRenderer
    ) {
        return r;
    }

    const guideSection = r.items[0].guideSectionRenderer;
    const order = configRead('sidebarContentsOrder');
    if (Array.isArray(order) && Array.isArray(guideSection.items)) {
        let orderChanged = false;
        for (const item of guideSection.items) {
            // Not every guide item is a guideEntryRenderer: a throw here would fail
            // the caller's JSON.parse and lose the whole guide response.
            const itemOrder = item.guideEntryRenderer?.navigationEndpoint?.browseEndpoint?.browseId
                || (item.guideEntryRenderer?.navigationEndpoint?.searchEndpoint && 'search');
            if (itemOrder && !order.some(orderItem =>
                (typeof orderItem === 'object' && orderItem !== null ? orderItem.browseId : orderItem) === itemOrder)) {
                order.push(itemOrder);
                orderChanged = true;
            }
        }
        if (orderChanged) configWrite('sidebarContentsOrder', order);
    }

    const currentOrder = configRead('sidebarContentsOrder');
    if (Array.isArray(currentOrder) && currentOrder.length === 0) {
        // Add all of the items in the sidebar to the sidebarContentsOrder
        if (Array.isArray(guideSection.items)) {
            const newOrder = [];
            for (const item of guideSection.items) {
                const browseId = item.guideEntryRenderer?.navigationEndpoint?.browseEndpoint?.browseId;
                if (browseId) {
                    newOrder.push(browseId);
                } else if (item.guideEntryRenderer?.navigationEndpoint?.searchEndpoint) {
                    newOrder.push('search');
                }
            }
            configWrite('sidebarContentsOrder', newOrder);
        }
    } else if (Array.isArray(currentOrder) && Array.isArray(guideSection.items)) {
        // Reorder the items based on the sidebarContentsOrder config key
        const items = guideSection.items;
        const copiedItems = origParse(JSON.stringify(items));

        for (const orderItem of currentOrder) {
            if (typeof orderItem === 'object' && orderItem !== null) {
                const customItem = GuideEntryRenderer(
                    orderItem.title,
                    {
                        browseEndpoint: {
                            browseId: orderItem.browseId
                        }
                    },
                    'PERSON'
                );
                copiedItems.push(customItem);
            }
        }

        const orderedItems = [];
        const placed = new Set();
        for (const orderItem of currentOrder) {
            const browseId = typeof orderItem === 'object' && orderItem !== null ? orderItem.browseId : orderItem;
            const index = copiedItems.findIndex(item => {
                const itemBrowseId = item.guideEntryRenderer?.navigationEndpoint?.browseEndpoint?.browseId;
                return itemBrowseId === browseId || (browseId === 'search' && item.guideEntryRenderer?.navigationEndpoint?.searchEndpoint);
            });
            if (index !== -1) {
                orderedItems.push(copiedItems[index]);
                placed.add(index);
            }
        }
        // Entries the stored order knows nothing about must survive, after the
        // ordered ones. The order is not scoped to a profile: it is learned from
        // whichever profile loads first, and only from entries exposing a
        // browseEndpoint.browseId. A YouTube Kids profile's guide entries don't,
        // so they were neither learned above nor matched here — dropping them
        // emptied the whole left menu on that profile (#643, #648).
        copiedItems.forEach((item, index) => {
            if (!placed.has(index)) orderedItems.push(item);
        });
        guideSection.items = orderedItems;
    }

    const disabledSidebarContents = configRead('disabledSidebarContents');
    const disableChannelsOnSidebar = configRead('disableChannelsOnSidebar');
    for (let i = 0; i < r.items.length; i++) {
        const section = r.items[i] && r.items[i].guideSectionRenderer;
        if (!section || !Array.isArray(section.items)) continue;
        section.originalItems = section.items.slice();
        for (let j = 0; j < section.items.length; j++) {
            const item = section.items[j] && section.items[j].guideEntryRenderer;
            if (!item) continue;
            const itemKey = item.navigationEndpoint?.browseEndpoint?.browseId
                || (item.navigationEndpoint?.searchEndpoint ? 'search' : null);
            if ((disabledSidebarContents?.length && itemKey && disabledSidebarContents.includes(itemKey))
                || (disableChannelsOnSidebar && item.thumbnail)) {
                section.items.splice(j, 1);
                j--;
            }
        }
    }

    return r;
};

configChangeEmitter.addEventListener('configChange', (e) => {
    if (e.detail.key === 'disabledSidebarContents' || e.detail.key === 'disableChannelsOnSidebar' || e.detail.key === 'sidebarContentsOrder') {
        const commandExecutor = getCommandExecutor();
        if (commandExecutor) {
            commandExecutor.executeFunction(new commandExecutor.commandFunction('reloadGuideAction'));
        }
    }
});
