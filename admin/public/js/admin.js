$.ajaxSetup({ headers: { 'X-CSRF-Token': $('meta[name="csrf-token"]').attr('content') } });

const record_multiselects = $('select.js_record_multiselect');
if (record_multiselects.length && $.fn.select2) {
  record_multiselects.select2({
    width: '100%',
    closeOnSelect: false,
    scrollAfterSelect: true,
    selectionCssClass: 'origin-record-selection',
    dropdownCssClass: 'origin-record-dropdown',
  });
}
$(document).ajaxError(function (event, xhr) {
  if (xhr.status === 401) window.location.href = '/login';
});

$(function () {
  var $health_list = $('#health_list');
  if (!$health_list.length) return;

  function render_health(body) {
    var checks = (body && body.data && body.data.checks) || {};
    var names = Object.keys(checks);
    $health_list.empty();
    if (!names.length) {
      $health_list.append($('<li>').text('No checks reported.'));
      return;
    }
    names.forEach(function (name) {
      var check = checks[name];
      var ok = check.ok;
      var label = ok ? '✓ OK' : '✗ Not ready';
      if (check.detail) label += ' (' + check.detail + ')';
      $health_list.append(
        $('<li>')
          .addClass(ok ? 'origin-status-ok' : 'origin-status-bad')
          .append($('<strong>').text(name + ': '))
          .append(document.createTextNode(label))
      );
    });
  }

  $.ajax({ url: '/health/ready', dataType: 'json' })
    .done(render_health)
    .fail(function (xhr) { render_health(xhr.responseJSON); });
});

$(document).on('submit', 'form.js_ajax_form', function (event) {
  event.preventDefault();
  var $form = $(this);
  if ($form.hasClass('js_price_form') && !$form.data('confirmed')) {
    var $list = $('#price_confirm_modal .js_confirm_list').empty();
    $form.find('.js_price_input').each(function () {
      var value = String($(this).val()).trim();
      $list.append($('<li>').text($(this).data('label') + ': ' + $($(this).data('current')).val() + ' → ' + (value ? '$' + value : 'unchanged')));
    });
    var when = $form.find('[name="effective_from"]').val();
    $list.append($('<li>').text('Effective: ' + (when ? when.replace('T', ' ') + ' (immediately if not in the future)' : 'immediately')));
    bootstrap.Modal.getOrCreateInstance(document.getElementById('price_confirm_modal')).show();
    return;
  }
  $form.data('confirmed', false);
  var data = {};
  $form.find('input[name], select[name], textarea[name]').each(function () {
    if (this.name === '_csrf') return;
    if (this.type === 'checkbox' && $(this).data('list')) {
      data[this.name] = data[this.name] || [];
      if (this.checked) data[this.name].push(this.value);
    } else if (this.type === 'checkbox') {
      data[this.name] = this.checked;
    } else {
      data[this.name] = $(this).data('number') ? Number($(this).val()) : $(this).val();
    }
  });

  if ($form.hasClass('js_city_form')) {
    if (data.id) data.revision = Number(data.revision);
    data.charges = $form.find('.js_city_charge').map(function () {
      var charge = {};
      $(this).find('[data-charge-field]').each(function () {
        charge[this.dataset.chargeField] = this.type === 'checkbox' ? this.checked : this.value;
      });
      return charge;
    }).get();
    data.storage_types = [];
    for (const row of $form.find('.js_city_storage_type')) {
      const type = {};
      for (const input of row.querySelectorAll('[data-storage-field]')) {
        type[input.dataset.storageField] = input.value;
        if (input.type === 'checkbox') type[input.dataset.storageField] = input.checked;
      }
      data.storage_types.push(type);
    }
    data.customer_types = [];
    for (const row of $form.find('.js_city_customer_type')) {
      const type = {};
      for (const input of row.querySelectorAll('[data-customer-type-field]')) {
        type[input.dataset.customerTypeField] = input.value;
        if (input.type === 'checkbox') type[input.dataset.customerTypeField] = input.checked;
      }
      data.customer_types.push(type);
    }
    for (const group of $form.find('.js_inventory_reasons')) {
      const reasons = [];
      for (const row of group.querySelectorAll('.js_inventory_reason')) {
        const reason = {};
        for (const input of row.querySelectorAll('[data-reason-field]')) {
          reason[input.dataset.reasonField] = input.value;
          if (input.type === 'checkbox') reason[input.dataset.reasonField] = input.checked;
        }
        reasons.push(reason);
      }
      data[group.dataset.reasons] = reasons;
    }
  }

  if ($form.hasClass('js_delivery_zone_form')) data.boundary = $form.data('boundary') ?? null;

  var $alert = $form.find('.form_alert').addClass('d-none').text('');
  $form.find('.is-invalid').removeClass('is-invalid');
  $form.find('.invalid-feedback').text('');
  var $submit = $form.find('[type="submit"]').prop('disabled', true);

  $.ajax({ url: $form.data('url'), method: 'POST', contentType: 'application/json', data: JSON.stringify(data), dataType: 'json' })
    .done(function (response) {
      const post_form = document.getElementById($form.data('post-redirect'));
      if (post_form) {
        if (post_form.dataset.useSavedId) post_form.elements.id.value = response.data.id;
        post_form.requestSubmit(post_form.querySelector('[name="page"][aria-current="page"]') ?? undefined);
      }
      else if ($form.data('redirect')) window.location.href = $form.data('redirect');
      else window.location.reload();
    })
    .fail(function (xhr) {
      var error = (xhr.responseJSON && xhr.responseJSON.error) || { message: 'Something went wrong. Please try again.' };
      if (error.code === 'QUOTE_CHANGED') return document.getElementById('order_confirm_navigation').requestSubmit();
      $alert.removeClass('d-none').text(error.message);
      $.each(error.fields || {}, function (name, message) {
        if (name === 'menu_ids') return $form.find('.js_menu_ids_error').text(message);
        $form.find('[name="' + name + '"]').addClass('is-invalid').siblings('.invalid-feedback').text(message).closest('details').prop('open', true);
      });
    })
    .always(function () { $submit.prop('disabled', false); });
});

$(document).on('click', '.js_post_action', function () {
  var $button = $(this);
  var data = { id: $button.data('id') };
  data[$button.data('field')] = String($button.data('value'));
  Object.assign(data, $button.data('extra'));
  const post_form = document.getElementById($button.data('post-redirect'));
  $.ajax({ url: $button.data('url'), method: 'POST', contentType: 'application/json', data: JSON.stringify(data), dataType: 'json' })
    .done(function () {
      if (post_form) post_form.requestSubmit(post_form.querySelector('[name="page"][aria-current="page"]') ?? undefined);
      else window.location.reload();
    })
    .fail(function (xhr) {
      var error = (xhr.responseJSON && xhr.responseJSON.error) || { message: 'Something went wrong. Please try again.' };
      $('#page_alert').removeClass('d-none alert-success').addClass('alert-danger').text(error.message);
    });
});

$(document).on('change', '#zone_warehouse_id', async function () {
  const warehouse = $(this);
  const types = $('#storage_type_id');
  const message = $('#zone_storage_message');
  const submit = warehouse.closest('form').find('button[type="submit"]');
  const previous = warehouse.data('request');
  if (previous) previous.abort();
  warehouse.removeData('request');
  types.empty().append($('<option>').val('').text('Choose a storage type')).prop('disabled', true);
  submit.prop('disabled', true);
  message.text('Select a warehouse to load available storage types.');
  if (!this.value) return;
  message.text('Loading storage types…');
  const request = $.getJSON('/get_storage_types', { warehouse_id: this.value });
  warehouse.data('request', request);
  try {
    const response = await request;
    if (warehouse.data('request') !== request) return;
    for (const type of response.data.storage_types) types.append($('<option>').val(type._id).text(type.name));
    if (!response.data.storage_types.length) {
      message.text('Add or enable a storage type in City Settings.');
      return;
    }
    message.text('');
    types.prop('disabled', false);
    submit.prop('disabled', false);
  } catch (error) {
    if (warehouse.data('request') !== request) return;
    message.text('Unable to load storage types.');
    if (error.responseJSON?.error?.message) message.text(error.responseJSON.error.message);
  }
});

// A closed section would hide the field that the browser wants to report.
document.addEventListener('invalid', function (event) {
  $(event.target).closest('details').prop('open', true);
}, true);

$(document).on('change', '#admin_type', function () {
  $('#permission_section').toggleClass('d-none', $(this).val() !== '1');
});

$(function () {
  for (const form of document.querySelectorAll('form')) {
    const country = form.elements.namedItem('country_id');
    const region = form.elements.namedItem('region_id');
    const customer_type = form.elements.namedItem('customer_type_id');
    if ((!country || !region || country.tagName !== 'SELECT' || region.tagName !== 'SELECT') && !customer_type) continue;
    const city = form.elements.namedItem('city_id');
    const warehouse = form.elements.namedItem('warehouse_id');
    const districts = [];
    for (const name of ['district_id', 'source_district_id', 'destination_district_id']) districts.push(form.elements.namedItem(name));
    $(form).on('change', '[name="country_id"], [name="region_id"], [name="city_id"]', function (event) {
      if (event.target === country && event.originalEvent) region.value = '';
      for (const select of [region, city, warehouse, customer_type, ...districts]) {
        if (select?.tagName !== 'SELECT') continue;
        for (const option of select.options) {
          if (!option.value) continue;
          const metadata = option.dataset;
          let visible = true;
          if (select === region && country?.value) visible = metadata.parentId === country.value;
          if (select === city) {
            if (country?.value) visible = metadata.cityId === country.value;
            if (region?.value) visible = visible && metadata.parentId === region.value;
          }
          if (select === warehouse || select === customer_type || districts.includes(select)) {
            if (country?.value) visible = metadata.cityId === country.value;
            if (region?.value) visible = visible && metadata.regionId === region.value;
            if (city?.value) visible = visible && metadata.parentId === city.value;
            else if (select.dataset.needsCity) visible = false;
          }
          option.hidden = !visible;
          option.disabled = !visible;
        }
        if (select.selectedOptions[0]?.disabled) select.value = '';
      }
      if (warehouse) $(warehouse).trigger('change');
      if (customer_type) $(customer_type).trigger('change');
    });
    if (country) $(country).trigger('change');
    else $(city).trigger('change');
  }

  const type = document.getElementById('admin_type');
  const allow_all = document.getElementById('can_view_all_regions');
  if (type && allow_all) {
    const region_fields = $(type.form).find('.js_geography_fields');
    $(type).add(allow_all).on('change', function () {
      const is_admin = type.value === '0';
      $('#global_scope_option').toggleClass('d-none', !is_admin);
      if (!is_admin) allow_all.checked = false;
      region_fields.toggleClass('d-none', allow_all.checked).find('select').prop('required', !allow_all.checked);
    });
    $(allow_all).trigger('change');
  }
});


$(document).on('change', '.js_select_all', function () {
  $(this).closest('.js_permission_group').find('input[name="menu_ids"]').prop('checked', this.checked);
});

$(document).on('change', '#menu_type', function () {
  $('#parent_menu_field').prop('hidden', $(this).val() !== 'child');
});

$(document).on('click', '.js_reset_password', function () {
  var $modal = $('#password_modal');
  $modal.find('[name="id"]').val($(this).data('id'));
  $modal.find('[name="password"]').val('');
  $modal.find('.js_admin_name').text($(this).data('name'));
  bootstrap.Modal.getOrCreateInstance($modal[0]).show();
});

$(document).on('click', '.js_view_permissions', function () {
  var $modal = $('#permissions_modal');
  var ids = String($(this).data('ids') || '').split(',').filter(Boolean);
  var $list = $modal.find('.js_permission_list').empty().append($('<li>').text('Loading…'));
  $modal.find('.js_admin_name').text($(this).data('name'));
  bootstrap.Modal.getOrCreateInstance($modal[0]).show();
  $.ajax({ url: '/get_menu_by_ids', method: 'POST', contentType: 'application/json', data: JSON.stringify({ ids: ids }), dataType: 'json' })
    .done(function (body) {
      $list.empty();
      if (!body.data.menus.length) $list.append($('<li>').text('No menus assigned.'));
      body.data.menus.forEach(function (menu) {
        var label = menu.title + (menu.url ? ' (' + menu.url + ')' : '') + (menu.is_hidden ? ' · additional' : '') + (menu.status === 0 ? ' · inactive' : '');
        $list.append($('<li>').text(label));
      });
    })
    .fail(function () { $list.empty().append($('<li>').text('Could not load permissions.')); });
});

$(document).on('click', '.js_theme_toggle', function () {
  var theme = document.documentElement.getAttribute('data-bs-theme') === 'dark' ? 'light' : 'dark';
  document.documentElement.setAttribute('data-bs-theme', theme);
  try { localStorage.setItem('origin_admin_theme', theme); } catch { return; }
});

$(document).on('click', '.js_sidebar_toggle', function () {
  if (window.matchMedia('(min-width: 992px)').matches) {
    var collapsed = document.documentElement.classList.toggle('origin-sidebar-collapsed');
    try { localStorage.setItem('origin_admin_sidebar', collapsed ? 'collapsed' : 'open'); } catch { return; }
  } else {
    bootstrap.Offcanvas.getOrCreateInstance(document.getElementById('origin_sidebar')).toggle();
  }
});

$(document).on('change', '#unit_type', function () {
  var count = $(this).val() === 'COUNT';
  $('#base_unit').val(count ? 'piece' : 'gram');
  $('#allow_decimal').prop('disabled', count);
  if (count) $('#allow_decimal').prop('checked', false);
});

$(document).on('change', '#selling_unit_id', function () {
  $('.js_base_label').text($(this).find('option:selected').data('base') || 'base units');
  $('.js_qty_input').trigger('input');
});

$(document).on('click', '.js_price_confirm', function () {
  bootstrap.Modal.getOrCreateInstance(document.getElementById('price_confirm_modal')).hide();
  $('form.js_price_form').data('confirmed', true).trigger('submit');
});

$(document).on('input', '.js_price_input', function () {
  var $input = $(this);
  var current = Number($($input.data('current')).data('cents'));
  var value = String($input.val()).trim();
  var text = '—';
  if (current > 0 && /^\d+(\.\d{1,2})?$/.test(value) && Number(value) > 0) {
    var change = ((Math.round(Number(value) * 100) - current) / current) * 100;
    text = (change > 0 ? '+' : '') + change.toFixed(2) + '%';
  }
  $('.js_change_' + ($input.attr('id') === 'retail_price' ? 'RETAIL' : 'WHOLESALE')).text(text);
});

$(document).on('input', '.js_qty_input', function () {
  var factor = Number($('#selling_unit_id option:selected').data('factor'));
  var code = $('#selling_unit_id option:selected').data('code');
  var qty = Number($(this).val());
  $(this).siblings('.form-text').text(factor && qty > 0 ? '= ' + Number((qty / factor).toFixed(3)) + ' ' + code : '');
});
$(document).on('click', '.js_add_charge, .js_add_storage_type', function () {
  if ($(this).hasClass('js_add_storage_type')) {
    $('#city_storage_types').append(document.getElementById('city_storage_type_template').content.cloneNode(true));
    $('#city_storage_types input[data-storage-field="name"]').last().trigger('focus');
    return;
  }
  var row = document.getElementById('city_charge_template').content.cloneNode(true);
  $('#city_charges').append(row).find('.js_empty_charges').addClass('d-none');
  $('#city_charges .js_city_charge').last().find('.js_edit_charge').trigger('click');
});

$(document).on('click', '.js_edit_charge', function () {
  var $button = $(this);
  var $row = $button.closest('tr');
  var $editors = $row.find('.js_charge_editor');
  var $summaries = $row.find('.js_charge_summary');
  if ($editors.first().hasClass('d-none')) {
    $editors.removeClass('d-none');
    $summaries.addClass('d-none');
    $button.text('Done');
    $row.find('[data-charge-field="name"]').trigger('focus');
    return;
  }
  var $fields = $row.find('[data-charge-field]');
  var method = Number($fields.filter('[data-charge-field="calculation_type"]').val());
  var value = $fields.filter('[data-charge-field="default_value"]').val();
  var name = $fields.filter('[data-charge-field="name"]').val();
  var code = $fields.filter('[data-charge-field="code"]').val();
  $summaries.eq(0).empty().text(name).append($('<br>'), $('<small>').addClass('text-secondary').text(code));
  $summaries.eq(1).text($fields.filter('[data-charge-field="operation"]').find(':selected').text());
  $summaries.eq(2).text($fields.filter('[data-charge-field="calculation_type"]').find(':selected').text());
  $summaries.eq(3).text(method === 2 ? value + '%' : '$' + value);
  $summaries.eq(4).text(method === 0 || $fields.filter('[data-charge-field="allow_override"]').prop('checked') ? 'Yes' : 'No');
  $summaries.eq(5).text($fields.filter('[data-charge-field="is_required"]').prop('checked') ? 'Yes' : 'No');
  var active = $fields.filter('[data-charge-field="is_active"]').prop('checked');
  $summaries.eq(6).text(active ? 'Active' : 'Inactive').toggleClass('origin-status-ok', active);
  $summaries.eq(7).text($fields.filter('[data-charge-field="sort_order"]').val());
  $summaries.removeClass('d-none');
  $editors.addClass('d-none');
  $button.text('Edit');
});

$(document).on('click', '.js_remove_charge, .js_remove_storage_type', function () {
  $(this).closest('tr').remove();
  if ($(this).hasClass('js_remove_storage_type')) return;
  $('#city_charges .js_empty_charges').toggleClass('d-none', $('#city_charges .js_city_charge').length > 0);
});

$(document).on('click', '.js_add_customer_type', function () {
  $('#city_customer_types').append(document.getElementById('city_customer_type_template').content.cloneNode(true));
  $('#city_customer_types [data-customer-type-field="name"]').last().trigger('focus');
});

$(document).on('click', '.js_remove_customer_type', function () {
  $(this).closest('tr').remove();
});

$(document).on('click', '.js_add_inventory_reason, .js_remove_inventory_reason', function () {
  if ($(this).hasClass('js_remove_inventory_reason')) {
    $(this).closest('.js_inventory_reason').remove();
    return;
  }
  const rows = this.closest('.js_inventory_reasons').querySelector('.js_inventory_reason_rows');
  rows.append(rows.querySelector('template').content.cloneNode(true));
  $(rows).find('[data-reason-field="name"]').last().trigger('focus');
});

$(document).on('input', '.js_inventory_operation [name="quantity"], .js_inventory_operation [name="approved_quantity"], .js_inventory_operation [name="rejected_quantity"]', function () {
  const form = this.form;
  const preview = form.querySelector('#inventory_preview');
  if (!preview) return;
  const operation = Number(form.dataset.operation);
  const factor = BigInt(form.dataset.factor);
  const on_hand = BigInt(form.dataset.onHand);
  if (operation === 2) {
    const approved = form.elements.approved_quantity.value;
    const rejected = form.elements.rejected_quantity.value;
    if (form.elements.destination_zone_id) form.elements.destination_zone_id.required = Number(approved) > 0;
    preview.value = '—';
    if (!/^\d{1,16}$/.test(approved) || !/^\d{1,16}$/.test(rejected)) return;
    const remaining = BigInt(form.dataset.uninspected) - (BigInt(approved) + BigInt(rejected)) * factor;
    if (remaining >= 0n) preview.value = (Number(remaining) / Number(factor)).toLocaleString('en-US') + ' ' + form.dataset.inputUnit;
    return;
  }
  const quantity = form.elements.quantity.value;
  let base;
  if (/^\d{1,16}$/.test(quantity)) base = BigInt(quantity) * factor;
  preview.value = '—';
  if (operation === 0) {
    const positive = base !== undefined && base > on_hand;
    $(form).find('.js_added_stock_valuation').toggleClass('d-none', !positive).find('input').prop('required', positive);
    if (base !== undefined) preview.value = (Number(base - on_hand) / Number(factor)).toLocaleString('en-US') + ' ' + form.dataset.inputUnit;
  }
  if (operation === 1 && base && base <= on_hand) {
    const cents = (base * BigInt(form.dataset.cost) + on_hand / 2n) / on_hand;
    preview.value = Intl.NumberFormat('en-US', { style: 'currency', currency: form.dataset.currency }).format(Number(cents) / 100);
  }
});

$(document).on('click', '.js_cancel_purchase', function () {
  var $button = $(this);
  var $modal = $('#purchase_cancel_modal');
  $modal.find('[name="id"]').val($button.data('id'));
  $modal.find('[name="revision"]').val($button.data('revision'));
  $modal.find('[name="reason"]').val('');
  $modal.find('.form_alert').addClass('d-none').text('');
  $modal.find('.js_cancel_order_number').text($button.data('number'));
  bootstrap.Modal.getOrCreateInstance($modal[0]).show();
});

$(function () {
  var $form = $('#purchase_form');
  if (!$form.length) return;
  var $city = $('#purchase_city');
  var original_city = $city.val();
  var draft_id = $form.attr('data-draft-id');
  var original_revision = $form.data('config-revision');
  var $warehouse = $('#warehouse_id');
  var $supplier = $('#supplier_id');
  var $charges = $('#purchase_charges');
  var $submit = $form.find('button[type="submit"][value]');
  var $alert = $form.find('.form_alert');
  var $reload = $('.js_reload_charges');
  var $review = $('.js_review_charges');
  var $reviewed = $('.js_charge_reviewed');
  var $old_charges = $('#saved_purchase_charges');
  var definitions = [];
  var city_revision = null;
  var pending;
  var previous_inputs = new Map();
  var stale_revision = null;
  var charge_methods = ['manual', 'fixed', 'percentage'];
  let purchase_currency = $form.attr('data-currency');
  const product_select_options = {
    width: '100%', selectionCssClass: 'origin-purchase-product', dropdownCssClass: 'origin-record-dropdown',
  };
  if ($.fn.select2) $form.find('.js_purchase_product').select2(product_select_options);

  function scaled(value, factor, max_decimals) {
    var parts = /^(\d{1,16})(?:\.(\d{1,9}))?$/.exec(String(value).trim());
    if (!parts || (parts[2] || '').length > max_decimals) return null;
    var fraction = parts[2] || '';
    var scale = 10n ** BigInt(fraction.length);
    var numerator = BigInt(parts[1] + fraction) * factor;
    var result = numerator / scale;
    return numerator % scale === 0n && result <= BigInt(Number.MAX_SAFE_INTEGER) ? result : null;
  }

  function decimal(cents) {
    var amount = BigInt(cents);
    return String(amount / 100n) + '.' + String(amount % 100n).padStart(2, '0');
  }

  function money(cents) {
    return (cents < 0n ? '−' : '') + '$' + decimal(cents < 0n ? -cents : cents);
  }

  function calculate_preview() {
    let subtotal = 0n;
    let line_number = 0;
    let item_count = 0;
    for (const row of $('#purchase_items .js_purchase_item')) {
      const $row = $(row);
      const $product = $row.find('.js_purchase_product option:selected');
      const $unit = $row.find('.js_purchase_unit option:selected');
      const $expected = $row.find('.js_expected_qty');
      const selling_code = $product.data('selling-unit');
      const purchase_code = $unit.data('code');
      const weighted = $unit.data('weight') === true;
      const selling_weight = $product.data('selling-weight') === true;
      const quantity_factor = BigInt($unit.data('factor') ?? 1);
      const selling_factor = BigInt($product.data('selling-factor') ?? 1);
      let purchase_decimals = 0;
      if (weighted) purchase_decimals = 9;

      $row.find('.js_item_number').text(++line_number);
      if ($product.val()) item_count += 1;
      $row.find('.js_selling_unit').text(selling_code ?? '—');
      $row.find('.js_purchase_qty_unit').text(purchase_code ?? '—');
      let cost_unit = purchase_code ?? '—';
      if (purchase_code && purchase_currency) cost_unit = purchase_currency + ' / ' + purchase_code;
      $row.find('.js_purchase_cost_unit').text(cost_unit);

      const units_selected = Boolean(selling_code && purchase_code);
      const same_unit = units_selected && $product.data('selling-id') === $unit.val();
      const compatible_weight = units_selected && weighted && selling_weight && $product.data('selling-base') === $unit.data('base');
      const manual_estimate = units_selected && !same_unit && !compatible_weight;
      $expected.prop('disabled', !manual_estimate).attr('placeholder', '—');
      if (manual_estimate) $expected.attr({ placeholder: 'Optional', 'aria-label': 'Expected ' + selling_code + ' per ' + purchase_code });
      $row.find('.js_expected_qty_unit').text(selling_code ?? '').toggle(manual_estimate);
      const quantity = scaled($row.find('.js_purchase_qty').val(), quantity_factor, purchase_decimals);

      let expected_label = '—';
      let expected_base;
      if (manual_estimate && !$expected.val().trim()) expected_label = 'Not Set';
      if (quantity && units_selected) {
        if (compatible_weight || same_unit) {
          expected_base = quantity;
        } else if (manual_estimate) {
          let selling_decimals = 0;
          if (selling_weight) selling_decimals = 9;
          const expected_per_unit_base = scaled($expected.val(), selling_factor, selling_decimals);
          if (expected_per_unit_base) {
            const estimate_numerator = quantity * expected_per_unit_base;
            if (estimate_numerator % quantity_factor === 0n) expected_base = estimate_numerator / quantity_factor;
          }
        }
      }
      if (expected_base !== undefined && expected_base <= BigInt(Number.MAX_SAFE_INTEGER)) {
        const scale = 1_000_000_000n;
        const scaled_total = (expected_base * scale * 2n + selling_factor) / (selling_factor * 2n);
        const fraction = String(scaled_total % scale).padStart(9, '0').replace(/0+$/, '');
        expected_label = String(scaled_total / scale);
        if (fraction) expected_label += '.' + fraction;
        expected_label += ' ' + selling_code;
      }
      $row.find('.js_expected_inventory').text(expected_label);

      const cost = scaled($row.find('.js_purchase_cost').val(), 100n, 2);
      if (!$product.val() || !$unit.val() || !quantity || cost === null) {
        $row.find('.js_line_total').text('—');
        continue;
      }
      const line = (quantity * cost * 2n + quantity_factor) / (quantity_factor * 2n);
      subtotal += line;
      $row.find('.js_line_total').text(money(line));
    }
    $('#purchase_item_count').text(item_count);
    $('#purchase_item_subtotal').text(money(subtotal));

    var additions = 0n;
    var deductions = 0n;
    var $summary = $('#purchase_charge_summary').empty();
    definitions.forEach(function (charge) {
      var percentage = charge.calculation_type === 2;
      var $input = $('#charge_' + charge._id);
      var input = scaled($input.val(), 100n, 2);
      if (input === null && charge.calculation_type === 0 && charge.is_required) return;
      var value = input ?? BigInt(percentage ? charge.default_percentage_bps : charge.default_amount_cents);
      var amount = percentage ? (subtotal * value + 5000n) / 10000n : value;
      if (charge.operation === 0) additions += amount;
      else deductions += amount;
      var name = charge.name + (percentage ? ' (' + decimal(value) + '%)' : '');
      $summary.append($('<dt>').addClass('col-7 fw-normal text-break').text(name),
        $('<dd>').addClass('col-5 text-end').text(money(charge.operation === 1 ? -amount : amount)));
    });
    $('#purchase_subtotal').text(money(subtotal));
    $('#purchase_additions').text(money(additions));
    $('#purchase_deductions').text(money(deductions));
    var total = subtotal + additions - deductions;
    $('#purchase_total').text(money(total)).toggleClass('origin-status-bad', total < 0n).toggleClass('origin-status-ok', total >= 0n);
  }

  function load_settings(keep_inputs) {
    if (pending) pending.abort();
    var city_id = $city.val();
    var selected_ids = [$supplier.val(), $warehouse.val()];
    if (keep_inputs) {
      $charges.find('input[data-editable="true"]').each(function () {
        previous_inputs.set(this.dataset.chargeId, { value: this.value, method: Number(this.dataset.method), name: this.dataset.chargeName });
      });
    } else {
      previous_inputs.clear();
      stale_revision = null;
    }
    city_revision = null;
    purchase_currency = '';
    definitions = [];
    $charges.empty();
    $review.addClass('d-none');
    $reviewed.prop('checked', false);
    $reload.addClass('d-none');
    $submit.prop('disabled', true);
    $supplier.add($warehouse).empty().append($('<option>').val('').text('Choose a city first')).prop('disabled', true);
    $old_charges.toggle(city_id === original_city);
    calculate_preview();
    $('.js_charge_status').text(city_id ? 'Loading city settings…' : 'Select a city to load its charges.');
    if (!city_id) return;
    pending = $.getJSON('/get_city_procurement_settings', { city_id: city_id, mode: draft_id ? 'edit' : 'add' })
      .done(function (body) {
        var data = body.data;
        var changed = (draft_id && city_id === original_city && original_revision !== data.revision) ||
          (stale_revision !== null && stale_revision !== data.revision);
        city_revision = data.revision;
        purchase_currency = data.currency;
        definitions = data.charges;
        $review.toggleClass('d-none', !changed);
        if (changed) $old_charges.prop('open', true);
        $('.js_charge_status').text(definitions.length ? 'Loaded from ' + data.name : 'No active charges for ' + data.name + '.');
        [$supplier, $warehouse].forEach(function ($select, index) {
          var options = index === 0 ? data.suppliers : data.warehouses;
          $select.empty().append($('<option>').val('').text(options.length ? 'Choose an option' : 'None available')).prop('disabled', false);
          options.forEach(function (row) { $select.append($('<option>').val(row._id).text(row.name)); });
          if (keep_inputs && selected_ids[index]) $select.val(selected_ids[index]);
          else if (city_id === original_city && $select.data('saved-id')) {
            var saved_id = $select.data('saved-id');
            if (options.some(function (row) { return row._id === saved_id; })) $select.val(saved_id);
            else $select.children().first().text(($select.data('saved-name') || 'Saved selection') + ' is unavailable');
          }
          if (!$select.val()) $select.val('');
        });
        if (!draft_id && !$('#purchase_date').data('changed')) $('#purchase_date').val(data.today);
        definitions.forEach(function (charge) {
          var percentage = charge.calculation_type === 2;
          var editable = charge.calculation_type === 0 || (charge.allow_override && data.can_override);
          var default_value = decimal(percentage ? charge.default_percentage_bps : charge.default_amount_cents);
          var id = 'charge_' + charge._id;
          var label = charge.name + ' (' + charge_methods[charge.calculation_type] + (percentage ? ', % of subtotal' : ', ' + data.currency) + ')';
          var $field = $('<div>').addClass('col-md-6').append($('<label>').addClass('form-label').attr('for', id).text(label));
          var $input = $('<input>').addClass('form-control').attr({ id: id, inputmode: 'decimal', maxlength: 19,
            'data-editable': editable, 'data-charge-id': charge._id, 'data-method': charge.calculation_type, 'data-charge-name': charge.name });
          var previous = previous_inputs.get(charge._id);
          if (!previous && draft_id && city_id === original_city && !previous_inputs.has(charge._id)) {
            var $saved = $old_charges.find('[data-id="' + charge._id + '"]');
            if ($saved.length && $saved.attr('data-entered') !== '') previous = { value: decimal($saved.attr('data-entered')), method: $saved.data('method') };
          }
          if (editable) {
            $input.attr('placeholder', default_value).prop('required', charge.calculation_type === 0 && charge.is_required);
            if (previous && previous.method === charge.calculation_type) $input.val(previous.value);
            if (charge.calculation_type === 0 && charge.is_required) {
              $field.append($input, $('<div>').addClass('form-text').text('Enter the amount for this purchase.'));
            } else $field.append($input);
          } else {
            var keep_override = previous && previous.method === charge.calculation_type && !changed && city_revision === original_revision;
            $input.prop('readonly', true).val(keep_override ? previous.value : default_value);
            $field.append($input);
          }
          $charges.append($field);
        });
        if (changed) {
          var $previous = $('<ul>').addClass('col-12 small text-secondary mb-0');
          previous_inputs.forEach(function (input, id) {
            if (input.value === '') return;
            var $current = $('#charge_' + id);
            if (!$current.length || !$current.is('[data-editable="true"]') || $current.data('method') !== input.method) {
              $previous.append($('<li>').text(input.name + ' · previous entry ' + input.value));
            }
          });
          if ($previous.children().length) $charges.append($previous);
        }
        $submit.prop('disabled', changed);
        calculate_preview();
      })
      .fail(function (xhr, status) {
        if (status === 'abort') return;
        $('.js_charge_status').text(xhr.responseJSON?.error.message || 'City settings could not be loaded.');
        $reload.removeClass('d-none');
      });
  }

  $form.on('click', '.js_leave_purchase', function (event) {
    if (!document.referrer) return;
    var previous = new URL(document.referrer);
    if (previous.origin === window.location.origin && ['/purchase_order_list', '/supplier_purchase_history'].includes(previous.pathname)) {
      event.preventDefault();
      window.history.back();
    }
  });
  $city.on('change', function () { load_settings(false); });
  $('#purchase_date').on('change', function () { $(this).data('changed', true); });
  $reload.on('click', function () { load_settings(true); });
  $reviewed.on('change', function () { $submit.prop('disabled', !this.checked || city_revision === null); });

  $form.on('click', '.js_add_purchase_item', function () {
    if ($('#purchase_items .js_purchase_item').length >= 100) return;
    $('#purchase_items').append(document.getElementById('purchase_item_template').content.cloneNode(true));
    const $product = $('#purchase_items .js_purchase_item').last().find('.js_purchase_product');
    if ($.fn.select2) {
      $product.select2(product_select_options);
      $product.next('.select2').find('.select2-selection').trigger('focus');
    } else {
      $product.trigger('focus');
    }
    calculate_preview();
  }).on('click', '.js_remove_item', function () {
    const $row = $(this).closest('tr');
    const $product = $row.find('.js_purchase_product');
    if ($product.hasClass('select2-hidden-accessible')) $product.select2('destroy');
    $row.remove();
    calculate_preview();
  }).on('change', '.js_purchase_product, .js_purchase_unit', function () {
    $(this).closest('tr').find('.js_purchase_qty, .js_expected_qty, .js_purchase_cost').val('');
    calculate_preview();
  }).on('change input', '#purchase_items input, #purchase_charges input', calculate_preview);

  $form.on('submit', function (event) {
    event.preventDefault();
    if (city_revision === null || (!$review.hasClass('d-none') && !$reviewed.prop('checked'))) return;
    var data = Object.fromEntries($form.serializeArray().map(function (field) { return [field.name, field.value]; }));
    data.intent = event.originalEvent?.submitter?.value || 'draft';
    data.procurement_revision = city_revision;
    if ($reviewed.prop('checked')) data.review_configuration = city_revision;
    if (draft_id) {
      data.id = draft_id;
      data.revision = $form.data('draft-revision');
    }
    data.items = [];
    for (const row of $('#purchase_items .js_purchase_item')) {
      const $row = $(row);
      const $expected = $row.find('.js_expected_qty');
      const item = { product_id: $row.find('.js_purchase_product').val(), purchase_unit_id: $row.find('.js_purchase_unit').val(),
        quantity: $row.find('.js_purchase_qty').val(), unit_cost: $row.find('.js_purchase_cost').val() };
      if (!$expected.prop('disabled')) item.expected_qty_per_purchase_unit = $expected.val();
      data.items.push(item);
    }
    data.charges = [];
    for (var input of $charges.find('input[data-editable="true"]')) {
      if (!input.value.trim()) continue;
      var value = scaled(input.value, 100n, 2);
      if (value === null) {
        $alert.removeClass('d-none').text('Enter a valid charge amount or percentage.');
        input.focus();
        return;
      }
      data.charges.push({ charge_id: input.dataset.chargeId, value: Number(value) });
    }
    $alert.addClass('d-none');
    $submit.prop('disabled', true);
    $city.prop('disabled', true);
    $.ajax({ url: $form.data('url'), method: 'POST', contentType: 'application/json', dataType: 'json', data: JSON.stringify(data) })
      .done(function (response) {
        const post_form = document.getElementById('purchase_details_navigation');
        if (post_form) {
          post_form.elements.namedItem('id').value = response.data.id;
          post_form.submit();
        } else window.location.href = $form.data('list-url');
      })
      .fail(function (xhr) {
        var error = xhr.responseJSON?.error;
        $alert.removeClass('d-none').text(error?.message || 'The purchase could not be saved. Try again.');
        if (error?.code === 'CONFIGURATION_CHANGED') {
          stale_revision = city_revision;
          city_revision = null;
          $reload.removeClass('d-none');
        }
        window.scrollTo(0, 0);
      })
      .always(function () {
        $city.prop('disabled', false);
        if (city_revision !== null) $submit.prop('disabled', false);
      });
  });
  if (original_city) load_settings(true);
  else calculate_preview();
});

$(function () {
  const $form = $('#stock_receiving_form');
  if (!$form.length) return;
  const $review = $('#review_stock_receiving');
  const $confirm = $('#confirm_stock_receiving');
  const $alert = $form.find('.form_alert');
  const modal = bootstrap.Modal.getOrCreateInstance(document.getElementById('confirm_receiving_modal'));

  function quantity_base(value, factor) {
    const match = /^(\d{1,16})(?:\.(\d{1,9}))?$/.exec(value.trim());
    if (!match || !Number.isSafeInteger(factor) || factor < 1) return null;
    const fraction = match[2] ?? '';
    const divisor = 10n ** BigInt(fraction.length);
    const numerator = BigInt(match[1] + fraction) * BigInt(factor);
    if (numerator % divisor || numerator / divisor > BigInt(Number.MAX_SAFE_INTEGER)) return null;
    return numerator / divisor;
  }

  $form.on('change', '.js_receive_selected', function () {
    const $item = $(this).closest('.js_receive_item');
    $item.find('[data-receipt-field]').prop('disabled', !this.checked);
    $item.find('.js_receive_options').toggleClass('d-none', !this.checked);
    $review.prop('disabled', !$form.find('.js_receive_selected:checked').length);
  });

  $form.on('input', '[data-receipt-field]', function () {
    const $item = $(this).closest('.js_receive_item');
    const field = this.dataset.receiptField;
    const purchase_value = $item.find('[data-receipt-field="received_purchase_quantity"]').val();
    const purchase_qty = quantity_base(purchase_value, $item.data('purchase-factor'));
    const selling_factor = $item.data('selling-factor');
    const $actual = $item.find('[data-receipt-field="actual_quantity"]');
    const $accepted = $item.find('[data-receipt-field="accepted_quantity"]');
    const $variance = $item.find('.js_receipt_variance').text('—');
    if (field === 'actual_quantity') $actual.data('manual', true);
    if (field === 'accepted_quantity') $accepted.data('manual', true);
    if (!purchase_qty) return;
    const ordered = BigInt($item.data('ordered'));
    const before = BigInt($item.data('previous'));
    if (purchase_qty > ordered - before) return;
    let expected;
    const direct_weight = $item.data('direct-weight');
    const same_count = $item.data('same-count');
    if (direct_weight) expected = purchase_qty;
    else if (same_count) expected = quantity_base(purchase_value, selling_factor);
    else if (Number.isSafeInteger($item.data('expected'))) {
      const whole = 2n * BigInt($item.data('expected'));
      expected = (whole * (before + purchase_qty) + ordered) / (2n * ordered) - (whole * before + ordered) / (2n * ordered);
    }
    if (field === 'received_purchase_quantity' && (direct_weight || same_count) && !$actual.data('manual') && expected !== null) {
      $actual.val((Number(expected) / selling_factor).toLocaleString('en-US', { maximumFractionDigits: 9, useGrouping: false }));
    }
    const actual = quantity_base($actual.val(), selling_factor);
    if (actual === null) return;
    if (!$accepted.data('manual') && ['actual_quantity', 'received_purchase_quantity'].includes(field)) $accepted.val($actual.val());
    if (expected === undefined || expected === null) return;
    const variance = Number(actual - expected) / selling_factor;
    let label = variance.toLocaleString('en-US', { maximumFractionDigits: 9, signDisplay: 'exceptZero' });
    label += ' ' + $item.data('selling-unit');
    $variance.text(label);
  });

  $form.on('submit', function (event) {
    event.preventDefault();
    if (!$review.prop('disabled')) modal.show();
  });

  $confirm.on('click', async function () {
    const fields = Object.fromEntries(new FormData($form[0]));
    fields.revision = Number(fields.revision);
    fields.items = [];
    for (const selected of $form.find('.js_receive_selected:checked')) {
      const item = selected.closest('.js_receive_item');
      const row = { purchase_order_item_id: item.dataset.id };
      for (const input of item.querySelectorAll('[data-receipt-field]')) row[input.dataset.receiptField] = input.value;
      fields.items.push(row);
    }
    $confirm.add($review).prop('disabled', true);
    $alert.addClass('d-none');
    modal.hide();
    try {
      const response = await $.ajax({ url: '/confirm_stock_receiving', method: 'POST', contentType: 'application/json', data: JSON.stringify(fields), dataType: 'json' });
      const receipt = document.getElementById('receipt_navigation');
      const purchase = document.getElementById('receiving_back');
      if (receipt) {
        receipt.elements.namedItem('id').value = response.data.id;
        receipt.submit();
      } else if (purchase) purchase.submit();
      else if ($form.data('receipt-list-url')) window.location.href = $form.data('receipt-list-url');
      else {
        $form.find('input, select').prop('disabled', true);
        $form.find('.js_receiving_back').text('Back');
        $alert.removeClass('d-none alert-danger').addClass('alert-success').text('Confirmed ' + response.data.unique_id + '.');
        window.scrollTo(0, 0);
      }
    } catch (xhr) {
      $alert.removeClass('d-none').text(xhr.responseJSON?.error?.message ?? 'Receiving could not be confirmed. Try again.');
      $confirm.add($review).prop('disabled', false);
      window.scrollTo(0, 0);
    }
  });
});

$(function () {
  const $filters = $('.js_inventory_filters');
  if (!$filters.length) return;
  const dependencies = [['category_id', 'product_id'], ['warehouse_id', 'storage_zone_id']];
  if (!$filters.find('select[name="country_id"]').length) dependencies.push(['city_id', 'warehouse_id']);
  for (const [parent, child] of dependencies) {
    const $parent = $filters.find('[name="' + parent + '"]');
    const $child = $filters.find('[name="' + child + '"]');
    $parent.on('change', function () {
      for (const option of $child.find('option').slice(1)) {
        option.disabled = Boolean(this.value && option.dataset.parentId !== this.value);
        if (child === 'storage_zone_id') {
          const city = $filters.find('[name="city_id"]').val();
          if (city && option.dataset.cityId !== city) option.disabled = true;
        }
        option.hidden = option.disabled;
      }
      if ($child.find('option:selected').prop('disabled')) $child.val('');
      $child.trigger('change');
    }).trigger('change');
  }
});

$(document).on('change', '.js_customer_form [name="customer_type_id"]', function () {
  const form = this.form;
  const is_business = this.selectedOptions[0]?.dataset.classification === 'BUSINESS';
  $('#business_details').toggleClass('d-none', !is_business);
  form.elements.business_name.required = is_business;
  let available = 0;
  if (form.elements.city_id.value) available = Array.from(this.options).filter((option) => option.value && option.dataset.parentId === form.elements.city_id.value).length;
  for (const option of this.options) {
    if (option.value && !form.elements.city_id.value) option.hidden = option.disabled = true;
  }
  if (this.selectedOptions[0]?.disabled) this.value = '';
  let help = '';
  if (!form.elements.city_id.value) help = 'Choose a city to see its customer types.';
  else if (!available) help = 'This city has no active customer types. Add them in Edit City.';
  $(form).find('.js_customer_type_help').text(help);
});

$(document).on('change', '#is_free_delivery_enabled', function () {
  $('#free_delivery_minimum_field').toggleClass('d-none', !this.checked).find('input').prop('required', this.checked);
});

$(function () {
  const element = document.getElementById('origin_map');
  if (!element || !window.L) return;
  const mode = element.dataset.mode;
  const $message = $('.js_map_message');
  const $result = $('.js_location_result');
  const latitude_input = document.getElementById('latitude');
  const longitude_input = document.getElementById('longitude');
  const $zone_form = $('.js_delivery_zone_form');
  const city_select = $zone_form[0]?.elements.namedItem('city_id');
  const css = getComputedStyle(document.documentElement);
  const zone_color = css.getPropertyValue('--origin-green').trim();
  const other_color = css.getPropertyValue('--origin-icon').trim();
  const map = L.map(element, { scrollWheelZoom: false }).fitWorld();
  L.tileLayer(element.dataset.tileUrl, {
    attribution: element.dataset.tileAttribution, maxZoom: 19, referrerPolicy: 'strict-origin-when-cross-origin',
  }).addTo(map);
  const other_zones = L.layerGroup().addTo(map);
  const drawing = L.layerGroup().addTo(map);
  let points = [];
  let snap_points = [];
  let pin;
  let request_number = 0;

  function show_other_zones(city_id, center_map) {
    other_zones.clearLayers();
    snap_points = [];
    if (!city_id) return;
    $.ajax({ url: '/get_city_delivery_zones', method: 'POST', contentType: 'application/json', data: JSON.stringify({ city_id }), dataType: 'json' })
      .done(function (body) {
        if (city_select && city_select.value !== city_id) return;
        const bounds = L.latLngBounds([]);
        for (const zone of body.data.zones) {
          if (zone._id === element.dataset.zoneId) continue;
          const corners = zone.boundary.coordinates[0].map((point) => L.latLng(point[1], point[0]));
          const label = document.createElement('span');
          label.textContent = zone.name;
          L.polygon(corners, { color: other_color, weight: 2, dashArray: '4 4', interactive: mode !== 'draw' }).bindTooltip(label).addTo(other_zones);
          snap_points.push(...corners);
          bounds.extend(corners);
        }
        $('.js_zone_currency').text(body.data.currency);
        if (!center_map) return;
        if (body.data.center) map.setView([body.data.center[1], body.data.center[0]], 13);
        else if (bounds.isValid()) map.fitBounds(bounds);
        else $message.text('No map center is set for ' + body.data.name + '. Zoom to the city, or set its map center in Edit City.');
      })
      .fail(function () { $message.text('The city map could not be loaded. Try again.'); });
  }

  function draw_boundary() {
    drawing.clearLayers();
    const polygon = L.polygon(points, { color: zone_color, weight: 3, interactive: false }).addTo(drawing);
    let boundary = null;
    if (points.length >= 3) {
      const ring = points.map((point) => [Number(point.lng.toFixed(6)), Number(point.lat.toFixed(6))]);
      boundary = { type: 'Polygon', coordinates: [[...ring, ring[0]]] };
    }
    $zone_form.data('boundary', boundary);
    $('.js_point_count').text(points.length + (points.length === 1 ? ' point' : ' points'));
    if (mode !== 'draw') return;
    for (const [index, point] of points.entries()) {
      const marker = L.marker(point, { draggable: true, title: 'Point ' + (index + 1), icon: L.divIcon({ className: 'origin-map-point', iconSize: [14, 14] }) }).addTo(drawing);
      marker.on('drag', function () {
        points[index] = marker.getLatLng();
        polygon.setLatLngs(points);
      });
      marker.on('dragend', function () {
        points[index] = snapped(marker.getLatLng());
        draw_boundary();
      });
      marker.on('click', function () {
        points.splice(index, 1);
        draw_boundary();
      });
    }
  }

  function snapped(point) {
    const position = map.latLngToContainerPoint(point);
    for (const corner of snap_points) {
      if (map.latLngToContainerPoint(corner).distanceTo(position) <= 12) return corner;
    }
    return point.wrap();
  }

  function money(cents, currency) {
    return Intl.NumberFormat('en-US', { style: 'currency', currency }).format(cents / 100);
  }

  function place_pin(check) {
    const latitude = Number(latitude_input.value);
    const longitude = Number(longitude_input.value);
    const valid = latitude_input.value.trim() && longitude_input.value.trim() && Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180;
    if (pin) pin.remove();
    pin = null;
    request_number += 1;
    if (!valid) {
      $result.text('Enter a valid latitude and longitude.').addClass('origin-status-bad').removeClass('origin-status-ok');
      return;
    }
    pin = L.marker([latitude, longitude], { draggable: true, title: 'Location' }).addTo(map);
    pin.on('dragend', function () { set_location(pin.getLatLng()); });
    if (!map.getBounds().contains(pin.getLatLng())) map.setView(pin.getLatLng(), Math.max(13, map.getZoom()));
    if (check) check_location();
  }

  function set_location(point) {
    latitude_input.value = point.wrap().lat.toFixed(6);
    longitude_input.value = point.wrap().lng.toFixed(6);
    place_pin(true);
  }

  function check_location() {
    const number = request_number;
    const data = { city_id: element.dataset.cityId, latitude: latitude_input.value, longitude: longitude_input.value, subtotal: document.getElementById('subtotal')?.value ?? '' };
    $result.text('Checking…').removeClass('origin-status-ok origin-status-bad');
    $.ajax({ url: '/get_delivery_zone_by_location', method: 'POST', contentType: 'application/json', data: JSON.stringify(data), dataType: 'json' })
      .done(function (body) {
        if (number !== request_number) return;
        const zone = body.data.delivery_zone;
        const price = body.data.delivery_price;
        let text = body.data.message;
        if (zone) text = 'Delivery zone: ' + zone.name + ' (' + zone.unique_id + ')';
        if (price && !price.is_minimum_met) text += '. Below the minimum order of ' + money(price.minimum_order_amount_cents, price.currency) + '.';
        else if (price?.is_free_delivery) text += '. Free delivery.';
        else if (price) text += '. Delivery fee ' + money(price.delivery_fee_cents, price.currency) + '.';
        const accepted = Boolean(zone) && price?.is_minimum_met !== false;
        $result.text(text).toggleClass('origin-status-ok', accepted).toggleClass('origin-status-bad', !accepted);
      })
      .fail(function (xhr) {
        if (number !== request_number) return;
        $result.text(xhr.responseJSON?.error?.message ?? 'The location could not be checked.').addClass('origin-status-bad');
      });
  }

  if (element.dataset.boundary) {
    points = JSON.parse(element.dataset.boundary).coordinates[0].slice(0, -1).map((point) => L.latLng(point[1], point[0]));
    draw_boundary();
    map.fitBounds(L.latLngBounds(points), { padding: [24, 24] });
  }
  if (mode === 'draw') {
    $('#is_free_delivery_enabled').trigger('change');
    $(city_select).on('change', function (event) {
      if (event.originalEvent && points.length) {
        points = [];
        draw_boundary();
      }
      $message.text(this.value ? 'Click the map to add boundary points.' : 'Choose a city, then click the map to add boundary points.');
      show_other_zones(this.value, !points.length);
    }).trigger('change');
    map.on('click', function (event) {
      points.push(snapped(event.latlng));
      draw_boundary();
    });
    $('.js_add_point').on('click', function () {
      const latitude = $('#point_latitude').val().trim();
      const longitude = $('#point_longitude').val().trim();
      if (!latitude || !longitude || !(Math.abs(latitude) <= 90) || !(Math.abs(longitude) <= 180)) {
        $message.text('Enter a valid point latitude and longitude.');
        return;
      }
      points.push(L.latLng(Number(latitude), Number(longitude)));
      draw_boundary();
      map.fitBounds(L.latLngBounds(points), { padding: [24, 24], maxZoom: 14 });
      $('#point_latitude, #point_longitude').val('');
      $('#point_latitude').trigger('focus');
    });
    $('.js_undo_point').on('click', function () {
      points.pop();
      draw_boundary();
    });
    $('.js_clear_points').on('click', function () {
      points = [];
      draw_boundary();
    });
    return;
  }
  const has_location = Boolean(latitude_input.value);
  show_other_zones(element.dataset.cityId, !has_location && !points.length);
  if (has_location) place_pin(true);
  map.on('click', function (event) { set_location(event.latlng); });
  $(latitude_input).add(longitude_input).on('change', function () {
    if (latitude_input.value.trim() && longitude_input.value.trim()) place_pin(mode === 'pin');
  });
  $('.js_location_check').on('submit', function (event) {
    event.preventDefault();
    place_pin(true);
  });
});

$(document).on('click', '.js_cancel_order', function () {
  const modal = $('#order_cancel_modal');
  modal.find('[name="id"]').val(this.dataset.id);
  modal.find('[name="revision"]').val(this.dataset.revision);
  modal.find('[name="reason"]').val('');
  modal.find('.form_alert').addClass('d-none').text('');
  modal.find('.js_cancel_order_number').text(this.dataset.number);
  bootstrap.Modal.getOrCreateInstance(modal[0]).show();
});

$(function () {
  const form = document.getElementById('order_form');
  if (!form) return;
  const customer = $('#order_customer');
  const address = $('#order_address');
  const warehouse = $('#order_warehouse');
  const rows = $('#order_items');
  const alert_box = $(form).find('.form_alert');
  const submit = $(form).find('button[type="submit"]');
  let currency = 'USD';
  let quote_request = null;
  let quote_timer = null;
  let is_saving = false;

  function money(cents) {
    if (cents === null || cents === undefined) return '—';
    return Intl.NumberFormat('en-US', { style: 'currency', currency }).format(cents / 100);
  }

  function post(url, data) {
    return $.ajax({ url, method: 'POST', contentType: 'application/json', data: JSON.stringify(data), dataType: 'json' });
  }

  function remote_search(url, extra) {
    return {
      delay: 250,
      data: (params) => ({ q: params.term ?? '', page: params.page ?? 1 }),
      transport: (params, success, failure) => post(url, { ...params.data, ...extra() }).done(success).fail(failure),
      processResults: (response) => ({ results: response.data.results, pagination: { more: response.data.more } }),
    };
  }

  function order_data() {
    const items = [];
    for (const row of rows.children('.js_order_item')) {
      items.push({ product_id: row.querySelector('.js_order_product').value, quantity: row.querySelector('.js_item_quantity').value });
    }
    return { customer_id: customer.val(), customer_address_id: address.val(), warehouse_id: warehouse.val(), items };
  }

  function show_errors(error) {
    for (const [name, message] of Object.entries(error.fields ?? {})) {
      const match = /^items\.(\d+)$/.exec(name);
      if (match) rows.children('.js_order_item').eq(Number(match[1])).find('.js_item_error').text(message);
      else $(form).find('[name="' + name + '"]').addClass('is-invalid');
    }
  }

  function clear_errors() {
    alert_box.addClass('d-none').text('');
    rows.find('.js_item_error').text('');
    $(form).find('.is-invalid').removeClass('is-invalid');
  }

  function show_messages(messages) {
    const list = $('#order_issues').empty();
    for (const message of messages) list.append($('<li>').text(message));
  }

  function refresh_rows() {
    const count = rows.children('.js_order_item').length;
    $('#order_items_empty').toggleClass('d-none', count > 0);
    $('.js_add_order_item').prop('disabled', !customer.val() || !warehouse.val() || count >= Number(form.dataset.maxItems));
  }

  async function load_quote() {
    if (quote_request) quote_request.abort();
    quote_request = null;
    clear_errors();
    $('#order_subtotal, #order_delivery_fee, #order_total').text('—');
    if (!customer.val()) return show_messages(['Choose a customer to start.']);
    const data = order_data();
    // Rows still being typed are left out until they have a product and quantity.
    const positions = [];
    for (const [index, item] of data.items.entries()) if (item.product_id && item.quantity) positions.push(index);
    data.items = positions.map((index) => data.items[index]);
    const request = post('/get_customer_order_quote', data);
    quote_request = request;
    try {
      const { data: quote } = await request;
      if (quote_request !== request) return;
      currency = quote.currency;
      for (const [index, item] of quote.items.entries()) {
        const row = rows.children('.js_order_item').eq(positions[index]);
        row.find('.js_item_quantity').attr({ min: item.minimum, step: item.step });
        row.find('.js_item_unit').text(item.unit_code);
        row.find('.js_item_available').text('—');
        if (item.available !== null) row.find('.js_item_available').text(item.available.toLocaleString('en-US', { maximumFractionDigits: 9 }) + ' ' + item.unit_code);
        row.find('.js_item_price').text(money(item.unit_price_cents));
        row.find('.js_item_total').text(money(item.line_total_cents));
      }
      $('#order_subtotal').text(money(quote.subtotal_cents));
      $('#order_delivery_fee').text(money(quote.delivery_fee_cents));
      $('#order_total').text(money(quote.total_amount_cents));
      let route_text = '';
      if (quote.route) route_text = quote.route.source_district_name + ' → ' + quote.route.destination_district_name + ' · ' + money(quote.route.delivery_fee_cents);
      $('#order_route_info').text(route_text);
      const messages = quote.issues.map((issue) => issue.message);
      if (positions.length < rows.children('.js_order_item').length) messages.push('Complete every product row or remove it.');
      if (!messages.length) messages.push('Ready to confirm. Stock is reserved only after the final confirmation.');
      show_messages(messages);
    } catch (error) {
      if (quote_request !== request) return;
      const details = error.responseJSON?.error ?? { message: 'The quote could not be loaded. Try again.' };
      const fields = {};
      for (const [name, message] of Object.entries(details.fields ?? {})) {
        const match = /^items\.(\d+)$/.exec(name);
        if (match) fields['items.' + positions[Number(match[1])]] = message;
        else fields[name] = message;
      }
      show_errors({ fields });
      show_messages([details.message]);
    }
  }

  function request_quote() {
    clearTimeout(quote_timer);
    quote_timer = setTimeout(load_quote, 300);
  }

  function setup_product(select) {
    $(select).select2({
      width: '100%', selectionCssClass: 'origin-purchase-product', dropdownCssClass: 'origin-record-dropdown', placeholder: 'Choose product',
      ajax: remote_search('/get_order_products', () => ({ customer_id: customer.val(), warehouse_id: warehouse.val() })),
    });
  }

  async function load_customer() {
    const customer_id = customer.val();
    submit.prop('disabled', true);
    for (const select of [address, warehouse]) select.empty().append($('<option>').val('').text('Loading…')).prop('disabled', true);
    try {
      const { data } = await post('/get_order_customer_options', { customer_id });
      if (customer.val() !== customer_id) return;
      currency = data.currency;
      $('#order_customer_info').text([data.city, data.region, data.country, data.classification].join(' · '));
      address.empty().append($('<option>').val('').text('Choose an address')).prop('disabled', false);
      for (const row of data.addresses) {
        let label = row.address_name + ' · ' + row.address;
        if (row.district) label = row.address_name + ' · ' + row.district + ' · ' + row.address;
        if (!row.is_deliverable) label += ' (delivery unavailable)';
        address.append($('<option>').val(row._id).text(label));
        if (row.is_default && row.is_deliverable && !form.dataset.id) address.val(row._id);
      }
      warehouse.empty().append($('<option>').val('').text('Choose a warehouse')).prop('disabled', false);
      for (const row of data.warehouses) warehouse.append($('<option>').val(row._id).text(row.name));
      if (data.warehouses.length === 1) warehouse.val(data.warehouses[0]._id);
      for (const select of [address, warehouse]) {
        const saved_id = select[0].dataset.savedId;
        if (saved_id && select.find('option[value="' + saved_id + '"]').length) select.val(saved_id);
        select[0].dataset.savedId = '';
      }
      $('#order_warehouse_field').toggleClass('d-none', data.warehouses.length < 2);
      submit.prop('disabled', false);
      refresh_rows();
      load_quote();
    } catch (error) {
      if (customer.val() !== customer_id) return;
      alert_box.removeClass('d-none').text(error.responseJSON?.error?.message ?? 'The customer could not be loaded. Try again.');
    }
  }

  customer.select2({ width: '100%', selectionCssClass: 'origin-order-customer', dropdownCssClass: 'origin-record-dropdown', placeholder: 'Choose customer', ajax: remote_search('/get_order_customers', () => ({})) });
  customer.on('change', function () {
    rows.empty();
    refresh_rows();
    clear_errors();
    load_customer();
  });
  address.on('change', request_quote);
  warehouse.on('change', function () { refresh_rows(); request_quote(); });

  $('.js_add_order_item').on('click', function () {
    rows.append(document.getElementById('order_item_template').content.cloneNode(true));
    setup_product(rows.find('.js_order_product').last());
    refresh_rows();
  });

  rows.on('select2:select', '.js_order_product', function (event) {
    const row = $(this).closest('tr');
    const product = event.params.data;
    const others = rows.find('.js_order_product').not(this).get();
    if (others.some((select) => select.value === product.id)) {
      $(this).empty().trigger('change');
      row.find('.js_item_error').text('This product is already in the order. Change its quantity instead.');
      return;
    }
    row.find('.js_item_unit').text(product.unit_code);
    row.find('.js_item_available').text(product.available.toLocaleString('en-US', { maximumFractionDigits: 9 }) + ' ' + product.unit_code);
    row.find('.js_item_price').text(money(product.unit_price_cents));
    row.find('.js_item_quantity').attr({ min: product.minimum, step: product.step }).val(product.minimum);
    request_quote();
  });
  rows.on('input', '.js_item_quantity', request_quote);
  rows.on('click', '.js_remove_order_item', function () {
    $(this).closest('tr').remove();
    refresh_rows();
    request_quote();
  });

  $(form).on('submit', async function (event) {
    event.preventDefault();
    if (is_saving) return;
    is_saving = true;
    clearTimeout(quote_timer);
    clear_errors();
    submit.prop('disabled', true);
    const data = { ...order_data(), notes: form.elements.notes.value };
    if (form.dataset.id) {
      data.id = form.dataset.id;
      data.revision = Number(form.dataset.revision);
    } else data.idempotency_key = form.dataset.key;
    try {
      const response = await post(form.dataset.url, data);
      let target = document.getElementById('order_details_navigation');
      if (event.originalEvent.submitter?.value === 'confirm') target = document.getElementById('order_confirm_navigation');
      if (!target) {
        window.location.href = form.dataset.listUrl;
        return;
      }
      target.elements.id.value = response.data.id;
      target.requestSubmit();
    } catch (error) {
      const details = error.responseJSON?.error ?? { message: 'The order could not be saved. Try again.' };
      alert_box.removeClass('d-none').text(details.message);
      show_errors(details);
      submit.prop('disabled', false);
      is_saving = false;
    }
  });

  for (const select of rows.find('.js_order_product')) setup_product(select);
  refresh_rows();
  if (customer.val()) load_customer();
});
