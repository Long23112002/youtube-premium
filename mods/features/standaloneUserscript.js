function getLocalHost() {
    return (typeof window !== 'undefined' && window.location && window.location.host)
        ? window.location.host
        : 'localhost:8099';
}

function redirectUrl(originalUrl) {
    if (!originalUrl) return originalUrl;

    try {
        if (typeof originalUrl === 'string' && originalUrl.startsWith('//')) {
            originalUrl = originalUrl.replace('//', 'https://');
        }
        const url = new URL(originalUrl, window.location.origin);
        const hostname = url.hostname;
        const localHost = getLocalHost();

        if (hostname === 'youtube.com' || hostname === 'www.youtube.com') {
            url.protocol = 'http:';
            url.host = localHost;
            return url.toString();
        }

        if (hostname.endsWith('googlevideo.com') || hostname.endsWith('youtube.com')
            || hostname.endsWith('gstatic.com') || hostname.endsWith('.google.com')
            || hostname.endsWith('.googleapis.com') || hostname.endsWith('googleusercontent.com')
            || hostname.endsWith('.ggpht.com')) {
            return 'http://' + localHost + '/cors-bypass/' + url.toString();
        }
    } catch (e) {
        console.error('Failed to parse URL during interception:', e);
    }

    return originalUrl;
}

function patchSrcDescriptor(proto) {
    const originalDesc = Object.getOwnPropertyDescriptor(proto, 'src');
    const setAttr = Element.prototype.setAttribute;
    Object.defineProperty(proto, 'src', {
        configurable: true,
        enumerable: true,
        get: originalDesc && originalDesc.get
            ? originalDesc.get
            : function () {
                return this.getAttribute('src') || '';
            },
        set: function (value) {
            const redirected = redirectUrl(value);
            if (originalDesc && originalDesc.set) {
                originalDesc.set.call(this, redirected);
            } else {
                setAttr.call(this, 'src', redirected);
            }
        }
    });
}

export default function () {
    const originalFetch = window.fetch;
    if (originalFetch) {
        window.fetch = function (input, init) {
            let targetUrl = '';
            let isRequestObject = false;

            if (typeof input === 'string') {
                targetUrl = redirectUrl(input);
            } else if (input instanceof URL) {
                targetUrl = redirectUrl(input.toString());
                input = new URL(targetUrl);
            } else if (input instanceof Request) {
                isRequestObject = true;
                targetUrl = redirectUrl(input.url);
            }

            if (isRequestObject) {
                if (input.method === 'POST' && targetUrl.indexOf('localhost') !== -1) {
                    const modifiedOptions = {
                        method: input.method,
                        headers: new Headers(input.headers),
                        mode: input.mode,
                        credentials: input.credentials,
                    };

                    if (input.body && !input.bodyUsed) {
                        return input.clone().arrayBuffer().then(function (buffer) {
                            modifiedOptions.body = buffer;
                            return originalFetch(targetUrl, modifiedOptions);
                        });
                    }

                    return originalFetch(targetUrl, modifiedOptions);
                }

                const redirectedRequest = new Request(targetUrl, input);
                return originalFetch.call(this, redirectedRequest, init);
            }

            return originalFetch.call(this, targetUrl, init);
        };
    }

    const originalOpen = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function (method, url, async, user, password) {
        const redirectedUrl = redirectUrl(url);
        if (redirectedUrl !== url) {
            async = true;
        }

        if (async === undefined) {
            async = true;
        }

        if (arguments.length > 3) {
            return originalOpen.call(this, method, redirectedUrl, async, user, password);
        }
        return originalOpen.call(this, method, redirectedUrl, async);
    };

    if (navigator.sendBeacon) {
        const originalSendBeacon = navigator.sendBeacon;
        navigator.sendBeacon = function (url, data) {
            return originalSendBeacon.call(this, redirectUrl(url), data);
        };
    }

    patchSrcDescriptor(HTMLImageElement.prototype);
    patchSrcDescriptor(HTMLScriptElement.prototype);
}
