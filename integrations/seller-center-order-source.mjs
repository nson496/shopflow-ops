const ORDER_STATUSES = new Set(['awaiting_shipment','in_transit','delivered','cancelled']);

function fail(code,message){return Object.assign(new Error(message),{code});}

/** Validate the all-pages contract at the browser-control boundary before data enters a sync preview. */
export function validateSellerCenterOrderSnapshot(snapshot,{shopId='',requireStableLineIds=false}={}){
  if(snapshot?.source!=='seller-center-ui')throw fail('SELLER_CENTER_SOURCE_INVALID','Nguồn đơn không phải Seller Center UI adapter.');
  if(snapshot.paginationComplete!==true||!Number.isInteger(Number(snapshot.pagesRead))||Number(snapshot.pagesRead)<1)throw fail('SELLER_CENTER_PAGINATION_UNVERIFIED','Chưa xác minh đã đọc hết các trang đơn.');
  if(!Array.isArray(snapshot.orders))throw fail('SELLER_CENTER_ORDER_SHAPE_INVALID','Seller Center không trả danh sách đơn hợp lệ.');
  const orderIds=new Set();
  let needsLineItemReview=0;
  const orders=snapshot.orders.map(order=>{
    const orderId=String(order?.orderId??'').trim();
    if(!orderId)throw fail('SELLER_CENTER_ORDER_ID_MISSING','Có đơn không có Order ID; dừng trước khi tạo preview.');
    if(orderIds.has(orderId))throw fail('SELLER_CENTER_DUPLICATE_ORDER','Order ID lặp sau khi đọc nhiều trang; dừng để tránh ghi trùng.');
    orderIds.add(orderId);
    const status=String(order.status||'');
    if(!ORDER_STATUSES.has(status))throw fail('SELLER_CENTER_STATUS_UNMAPPED','Có trạng thái đơn chưa được ánh xạ rõ; không đưa vào sync.');
    if(!Array.isArray(order.items)||order.items.length===0)throw fail('SELLER_CENTER_LINE_ITEMS_MISSING','Đơn không có line item đã nhận diện; cần đối chiếu giao diện.');
    const lineIds=new Set();
    let orderNeedsLineItemReview=false;
    const items=order.items.map(item=>{
      const lineId=String(item?.lineId??'').trim();
      if(!lineId){
        needsLineItemReview++;
        orderNeedsLineItemReview=true;
        if(requireStableLineIds)throw fail('SELLER_CENTER_LINE_ITEM_ID_MISSING','Thiếu line-item ID ổn định; không thể chống ghi trùng an toàn.');
      } else if(lineIds.has(lineId)) throw fail('SELLER_CENTER_DUPLICATE_LINE_ITEM','Line-item ID lặp trong cùng Order ID; dừng để tránh ghi trùng.');
      else lineIds.add(lineId);
      const quantity=Number(item?.quantity);
      const validQuantity=Number.isInteger(quantity)&&quantity>0;
      if(!validQuantity)throw fail('SELLER_CENTER_QUANTITY_UNMAPPED','Có số lượng không hợp lệ hoặc chưa nhận diện trong bảng đơn.');
      return {...item,lineId,quantity,lineItemReview:!lineId||item.lineItemReview===true};
    });
    return {...order,orderId,items,needsLineItemReview:orderNeedsLineItemReview||order.needsLineItemReview===true};
  });
  return {...snapshot,shopId:String(shopId||''),orders,scope:'all-pages',needsLineItemReview};
}

export function createSellerCenterOrderSource({browserControl}={}){
  if(typeof browserControl?.readOrders!=='function')throw new TypeError('Seller Center order source cần browserControl.readOrders.');
  return {
    status(){return {source:'seller-center-ui',scope:'all-pages',enabled:false,message:'Nguồn chỉ đọc qua UI; browser control vẫn cần được bật riêng.'};},
    async readOrders({profileId,shopId,status='',requireStableLineIds=false}={}){
      if(!String(profileId||'').trim()||!String(shopId||'').trim())throw fail('SELLER_CENTER_TARGET_REQUIRED','Cần Profile và Shop đã map trước khi đọc đơn.');
      const result=await browserControl.readOrders({profileId,shopId,status,requireStableLineIds});
      return validateSellerCenterOrderSnapshot(result,{shopId,requireStableLineIds});
    }
  };
}
