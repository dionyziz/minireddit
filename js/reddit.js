var Reddit = {
    downloadPost: function(name, callback) {
        // post factory, download from reddit
        console.log('Loading post ' + name);
        $.get('post.php', {
            name: name
        }, function(postList) {
            var post = postList.data.children[0].data;

            callback(new Reddit.Post(post));
        }, 'json');
    },
    Post: function(data) {
        this.name = data.name;
        this.title = data.title;
        this.url = data.url;
        this.permalink = data.permalink;
    },
    Channel: function(subreddits) {
        if (typeof subreddits == 'string') {
            subreddits = [subreddits];
        }
        this.subreddits = subreddits;
        this.items = [];
        // The dedup dict must live on the instance, not the prototype:
        // the dashboard and the main viewer each create a Channel, and
        // a prototype-level dict was shared between them, so items
        // loaded by one channel were skipped as duplicates by the
        // other. A fully-duplicate page was then misreported as "end of
        // subreddit" even though more posts existed (issue #21).
        this.itemsDict = {};
        // Server-provided cursor for the next page. It is null only
        // when reddit explicitly says this was the last page; it stays
        // '' for responses that do not carry one (legacy behaviour).
        this.after = '';
        this.currentID = 0;
        this.limit = 25;
        // A feed request is in flight; overlapping requests are
        // coalesced instead of firing duplicates for the same cursor.
        this.downloading = false;
        this.pendingCallbacks = [];
        this.networkRetries = 0;
        this.collisionRetries = 0;

        this.onnewitemavailable = function() {};
        this.onerror = function() {};
    },
};

Reddit.Channel.prototype = {
    constructor: Reddit.Channel,
    getCurrent: function(callback) {
        var self = this;

        if (this.items.length > this.currentID) {
            // current item is already downloaded, return immediately
            return callback(this.items[this.currentID]);
        }
        if (this.after === null) {
            // We already know the feed ended; don't hit the server again.
            console.log('End of subreddit.');
            return this.onerror();
        }
        if (this.downloading) {
            // An overlapping request is already in flight. Firing a
            // second request for the same cursor would produce two
            // responses whose arrival order we don't control, and the
            // losing response would see an all-duplicate page. Wait
            // for the in-flight request and re-evaluate instead;
            // currentID may have moved in the meantime.
            this.pendingCallbacks.push(function() {
                self.getCurrent(callback);
            });
            return;
        }
        // we don't yet have the current item; download it
        this.downloadNextPage(function() {
            callback(self.items[self.currentID]);
        });
    },
    downloadNextPage: function(ondone, onerror) {
        var self = this;

        if (this.downloading) {
            // getCurrent() queues overlapping callers; a direct second
            // call here would race the in-flight request.
            return;
        }
        this.downloading = true;

        var after = '';
        if (this.items.length > 0) {
            after = this.after || this.items[this.items.length - 1].name;
        }
        $.get('feed.php', {
            r: this.subreddits.join('+'),
            after: after,
            limit: this.limit
        }, function(feed) {
            self.downloading = false;

            if (feed == null || feed.error || !feed.data || !$.isArray(feed.data.children)) {
                // Empty or malformed response (e.g. feed.php could not
                // reach reddit): a transient failure. It is not "end of
                // feed" and not "subreddit does not exist".
                self.handleTransientFailure(ondone, onerror);
                return;
            }
            self.networkRetries = 0;

            // Remember the server cursor: it is the authoritative
            // position of the next page, and it is null only when
            // reddit explicitly says there are no more pages.
            if (typeof feed.data.after != 'undefined') {
                self.after = feed.data.after;
            }

            var prevlength = self.items.length;

            feed.data.children = feed.data.children.map(function(item) {
                return new Reddit.Post(item.data);
            }).filter(function(item) {
                // Make sure we only inject new content by looking at what
                // has been shown already.
                // This is important, as pages in reddit may have changed
                // during ranking.
                if (typeof self.itemsDict[item.name] !== 'undefined') {
                    console.log('Skipping already loaded item', item.name);
                    return false;
                }
                return true;
            });
            self.items.push.apply(self.items, feed.data.children);

            var newlength = self.items.length;

            for (var i = 0; i < feed.data.children.length; ++i) {
                var item = feed.data.children[i];
                self.onnewitemavailable(item);
                self.itemsDict[item.name] = true;
            }

            if (newlength > prevlength) {
                // normal successful pagination; behaviour unchanged
                self.collisionRetries = 0;
                ondone();
                self.flushPendingCallbacks();
                return;
            }
            if (self.after && self.after != after && ++self.collisionRetries <= 5) {
                // Every item on this page was already loaded (reddit
                // re-ranked the feed between pages), but the server
                // still has more: advance past this page using the
                // server cursor instead of reporting end of feed.
                console.log('Page contained only already loaded items; advancing.');
                self.downloadNextPage(ondone, onerror);
                return;
            }
            // genuine end of feed: nothing new and no next page (or the
            // server keeps handing back the same cursor)
            console.log('End of subreddit.');
            if (typeof onerror == 'function') {
                onerror();
            }
            else {
                self.onerror();
            }
            self.flushPendingCallbacks();
        }, 'json').fail(function() {
            self.handleTransientFailure(ondone, onerror);
        });
    },
    handleTransientFailure: function(ondone, onerror) {
        this.downloading = false;

        if (this.networkRetries < 2) {
            // Transient network failure: retry immediately (bounded,
            // no timers) before giving up. Never report end of feed.
            this.networkRetries += 1;
            console.log('Feed request failed; retrying (' + this.networkRetries + '/2).');
            this.downloadNextPage(ondone, onerror);
            return;
        }
        this.networkRetries = 0;
        console.log('Could not load feed.');
        Render.networkError();
        // Queued callers stay parked; the next user action retries.
        // Reporting end of feed here would be wrong: more posts exist.
    },
    flushPendingCallbacks: function() {
        var queued = this.pendingCallbacks;
        this.pendingCallbacks = [];

        for (var i = 0; i < queued.length; ++i) {
            queued[i]();
        }
    },
    goNext: function(onerror) {
        if (typeof onerror == 'function') {
            this.onerror = onerror;
        }

        ++this.currentID;
    },
    goPrevious: function(onerror) {
        if (this.currentID - 1 < 0) {
            if (typeof onerror == 'function') {
                return onerror();
            }
            return;
        }
        --this.currentID;
    }
};
