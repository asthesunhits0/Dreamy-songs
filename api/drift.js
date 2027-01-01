import {createHandler} from '../server/app.js'
import {cloudStore} from '../server/cloud-store.js'

export default {fetch:createHandler(cloudStore())}
