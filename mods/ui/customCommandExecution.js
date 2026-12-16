let cachedExecutor = null;

function getCommandExecutor() {
    if (cachedExecutor) return cachedExecutor;
    if (!window._yttv) return;

    let instance;
    let executeFunction;

    for (const key in window._yttv) {
        const entry = window._yttv[key];
        if (!entry || typeof entry.getInstance !== 'function') continue;

        if (entry.toString().includes('ytlrActionRouter')) {
            try {
                instance = entry.getInstance();
            } catch (e) {
                continue;
            }
            if (instance) break;
        } else {
            try {
                const tempInstance = entry.getInstance();
                const proto = tempInstance && Object.getPrototypeOf(tempInstance);
                if (!proto) continue;
                const keys = Object.getOwnPropertyNames(proto);
                for (const methodKey of keys) {
                    if (typeof tempInstance[methodKey] === 'function' && tempInstance[methodKey].toString().includes('ytlrActionRouter')) {
                        executeFunction = tempInstance[methodKey];
                        instance = tempInstance;
                        break;
                    }
                }
                if (instance) break;
            } catch (e) { }
        }
    }

    if (!instance) return;

    if (!executeFunction) {
        const proto = Object.getPrototypeOf(instance);
        if (!proto) return;
        const keys = Object.getOwnPropertyNames(proto);
        for (const methodKey of keys) {
            if (typeof instance[methodKey] === 'function' && instance[methodKey].toString().includes('ytlrActionRouter')) {
                executeFunction = instance[methodKey];
                break;
            }
        }
    }

    if (!executeFunction) return;

    let commandFunction;
    for (const key in window._yttv) {
        const entry = window._yttv[key];
        if (entry && typeof entry === 'function' && entry.toString().includes('this.actionName')) {
            commandFunction = entry;
            break;
        }
    }

    if (!commandFunction) return;

    cachedExecutor = {
        executeFunction: executeFunction.bind(instance),
        commandFunction
    };
    return cachedExecutor;
}

export default getCommandExecutor;
