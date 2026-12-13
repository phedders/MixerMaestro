const { EventEmitter } = require('events');
const service = new EventEmitter();
service.start = () => {};
service.stop = () => {};
service.publish = () => {};
service.unpublish = () => {};
service.getRemoteSessions = () => [];
module.exports = service;
